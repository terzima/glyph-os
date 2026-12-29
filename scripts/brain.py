"""Local Basic Memory adapter. The owner's Markdown is never opened for writing."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

os.umask(0o077)
PROJECT = 'shared'
VERSION = '1.1.0'


def environment(root):
    cache = root / 'cache'
    return dict(PATH=f"{root}/venv/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
                HOME=str(root/'home'), TMPDIR=str(root/'tmp'), XDG_CACHE_HOME=str(cache),
                BASIC_MEMORY_CONFIG_DIR=str(root/'home/.basic-memory'), HF_HOME=str(cache/'hf'),
                FASTEMBED_CACHE_PATH=str(cache/'fastembed'), HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                BASIC_MEMORY_LOGFIRE_ENABLED='false', LOGFIRE_SEND_TO_LOGFIRE='false',
                BASIC_MEMORY_AUTO_UPDATE='false', BASIC_MEMORY_NO_PROMOS='1', DO_NOT_TRACK='1',
                BASIC_MEMORY_SEMANTIC_SEARCH_ENABLED='true', BASIC_MEMORY_SYNC_CHANGES='false')


def command(root, *args):
    subprocess.run([root/'venv/bin/basic-memory', *args], env=environment(root), cwd=root,
                   stdout=sys.stderr, check=True)


def refresh(root, notes):
    if not notes.is_dir() or notes.is_symlink():
        sys.exit('Shared notes folder unavailable')
    mirror = root/'indexed-notes'
    stamp = root/'indexed.json'
    with (root/'refresh.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        previous = json.loads(stamp.read_text()) if stamp.exists() else {}
        current = {}
        total = 0
        for source in notes.rglob('*.md'):
            relative = source.relative_to(notes)
            if any(part.startswith('.') for part in relative.parts) or source.is_symlink() or not source.is_file():
                continue
            if source.resolve() != source:
                continue
            total += source.stat().st_size
            if total > 32 * 1024**2 or source.stat().st_size > 256 * 1024:
                sys.exit('Shared Markdown exceeds the local indexing limit')
            data = source.read_bytes()
            name = str(relative)
            current[name] = hashlib.sha256(data).hexdigest()
            target = mirror/relative
            if previous.get(name) != current[name] or not target.exists():
                stamp.unlink(missing_ok=True)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
        for target in mirror.rglob('*.md'):
            if str(target.relative_to(mirror)) not in current:
                stamp.unlink(missing_ok=True)
                target.unlink()
        if not stamp.exists() or current != previous:
            command(root, 'reindex', '-p', PROJECT)
            stamp.write_text(json.dumps(current))


def install(args):
    root = args.runtime.resolve()
    notes = args.notes.resolve()
    host = args.host.resolve()
    if root == notes or root in notes.parents or notes in root.parents or host == notes or notes in host.parents:
        sys.exit('Keep shared notes separate from runtime and host data')
    if root.exists() and any(root.iterdir()) and not (root/'.glyph-brain').is_file() and not (root/'notes.path').is_file():
        sys.exit('Use an empty dedicated runtime directory')
    config = host/'mcp.json'
    if config.is_symlink() or not host.is_dir() or (config.exists() and (not config.is_file() or config.stat().st_mode & 0o077)):
        sys.exit('Choose a local host data directory')
    settings = json.loads(config.read_text()) if config.exists() else {'tools': []}
    tools = settings['tools']
    if set(settings) != {'tools'} or not isinstance(tools, list):
        sys.exit('Unexpected MCP configuration')
    python = root/'venv/bin/python'
    script = root/'brain.py'
    for agent in dict.fromkeys(args.agents):
        grant = dict(id='brain-'+agent, agent=agent, label='Search shared company notes', tool='bm_search',
                     project=PROJECT, command=str(python), args=[str(script),'serve'], paired=args.paired, automatic=True)
        old = next((t for t in tools if t['id'] == grant['id']), None)
        if old and old != grant:
            sys.exit('Existing grant differs: ' + grant['id'])
        if not old:
            tools.append(grant)
    root.mkdir(parents=True, exist_ok=True)
    (root/'.glyph-brain').touch()
    for directory in [notes, root/'home', root/'tmp', root/'cache', root/'indexed-notes']:
        directory.mkdir(parents=True, exist_ok=True)
    binding = root/'notes.path'
    if binding.exists() and binding.read_text() != str(notes):
        sys.exit('This runtime is bound to another folder')
    env = dict(os.environ, UV_CACHE_DIR=str(root/'cache/uv'), TMPDIR=str(root/'tmp'))
    if not python.exists():
        subprocess.run(['uv','venv','--python','3.12',str(root/'venv')], env=env, check=True)
    subprocess.run(['uv','pip','install','--python',str(python),'basic-memory=='+VERSION], env=env, check=True)
    model = environment(root)
    model.pop('HF_HUB_OFFLINE')
    subprocess.run([python,'-c',"from fastembed import TextEmbedding; import os; TextEmbedding('BAAI/bge-small-en-v1.5',cache_dir=os.environ['FASTEMBED_CACHE_PATH'])"], env=model, check=True)
    if not binding.exists():
        command(root, 'project','add',PROJECT,str(root/'indexed-notes'),'--local')
        binding.write_text(str(notes))
    refresh(root, notes)
    shutil.copyfile(__file__, script)
    tmp = host/'mcp.json.new'
    with tmp.open('x') as out:
        json.dump(settings, out, indent=2)
    tmp.replace(config)


if __name__ == '__main__':
    if sys.argv[1:] == ['serve']:
        root = Path(__file__).resolve().parent
        refresh(root, Path((root/'notes.path').read_text()))
        os.chdir(root)
        os.execve(root/'venv/bin/basic-memory', ['basic-memory','mcp'], environment(root))
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('notes','host','runtime'):
        parser.add_argument('--'+option, type=Path, required=True)
    parser.add_argument('--paired', action='store_true')
    parser.add_argument('agents', nargs='+')
    install(parser.parse_args())
