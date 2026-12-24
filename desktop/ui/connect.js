const $ = id => document.getElementById(id)

async function connect(link) {
  $('connect').disabled = $('retry').disabled = true
  $('connect').textContent = 'Connecting…'
  $('error').hidden = true
  try {
    // On success the app replaces this window.
    if (await window.__TAURI_INTERNALS__.invoke('connect', { link })) return
  } catch (error) {
    $('error').textContent = String(error)
    $('error').hidden = false
    if (!link) $('retry').hidden = false
  }
  $('connect').disabled = $('retry').disabled = false
  $('connect').textContent = 'Connect'
  $('link').focus()
}

$('form').addEventListener('submit', event => {
  event.preventDefault()
  const link = $('link').value.trim()
  if (link) void connect(link)
})
$('retry').addEventListener('click', () => void connect(null))
void connect(null).then(() => {
  // Set only by the smoke build.
  if (window.__SMOKE_LINK__ && $('error').hidden) {
    $('link').value = window.__SMOKE_LINK__
    $('form').requestSubmit()
  }
})
