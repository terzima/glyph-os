"""Offline speech recognition for transcribe.ts. The open video is stdin, so no path or URL is ever opened."""
import json
import os
import signal
import sys

LIMIT_SECONDS, MAX_AUDIO_SECONDS = int(sys.argv[3]), int(sys.argv[4])
signal.alarm(LIMIT_SECONDS)  # Ends this process even if the host has died.
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')

import av
import numpy as np
from faster_whisper import WhisperModel

RATE = 16_000


def decode(demuxer):
    chunks, size, limit = [], 0, MAX_AUDIO_SECONDS * RATE
    # The fixed demuxer keeps playlists and concat scripts out.
    with av.open(os.fdopen(0, 'rb'), format=demuxer, metadata_errors='ignore') as media:
        if not media.streams.audio:
            return None, False
        resampler = av.AudioResampler(format='s16', layout='mono', rate=RATE)

        def frames():
            for frame in media.decode(media.streams.audio[0]):
                frame.pts = None
                yield from resampler.resample(frame)
            yield from resampler.resample(None)

        for frame in frames():
            chunks.append(frame.to_ndarray().reshape(-1))
            size += chunks[-1].size
            if size > limit:
                break
    if not size:
        return None, False
    return np.concatenate(chunks)[:limit].astype(np.float32) / 32768, size > limit


try:
    audio, truncated = decode(sys.argv[2])
except (av.error.FFmpegError, ValueError):
    sys.exit(3)

# faster-whisper splits these languages by character, without spaces.
UNSPACED = {'zh', 'ja', 'th', 'lo', 'my', 'yue'}


def timed(words, language):
    parts = []
    for word in words or []:
        # Pieces such as the "-five" in "twenty-five" belong to the word before them.
        if parts and language not in UNSPACED and not word.word.startswith(' '):
            parts[-1][1] = word.end
            parts[-1][2] += word.word
        else:
            parts.append([word.start, word.end, word.word])
    return [[round(float(start), 3), round(float(end), 3), text] for start, end, text in parts]


segments = []
if audio is not None:
    model = WhisperModel(sys.argv[1], device='cpu', compute_type='int8', cpu_threads=4, local_files_only=True)
    found, info = model.transcribe(audio, beam_size=3, vad_filter=True, word_timestamps=True, condition_on_previous_text=False)
    segments = [[round(s.start, 3), round(s.end, 3), s.text, timed(s.words, info.language)] for s in found]
json.dump({'segments': segments, 'truncated': truncated}, sys.stdout)
