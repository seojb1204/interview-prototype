# Offline Windows Desktop SAPI. Do not record a microphone or send text to a service.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Path $PSScriptRoot -Parent
$output = Join-Path $root 'test-results/speech'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$lines = Get-Content -LiteralPath (Join-Path $root 'fixtures/speech-ko.json') -Raw -Encoding utf8 | ConvertFrom-Json
$voice = New-Object -ComObject SAPI.SpVoice
$ko = $voice.GetVoices() | Where-Object { $_.GetDescription() -match 'Heami Desktop' } | Select-Object -First 1
if (-not $ko) { throw 'Microsoft Heami Desktop is not installed.' }
$voice.Voice = $ko
foreach ($rate in -3, 0, 3) {
  $voice.Rate = $rate
  for ($n = 0; $n -lt $lines.Count; $n++) {
    $stream = New-Object -ComObject SAPI.SpFileStream
    $format = New-Object -ComObject SAPI.SpAudioFormat
    $format.Type = 18
    $stream.Format = $format
    $file = Join-Path $output "ko-$rate-$n.wav"
    $stream.Open($file, 3, $false)
    try {
      $voice.AudioOutputStream = $stream
      $null = $voice.Speak($lines[$n], 0)
    } finally { $stream.Close() }
    Get-Item -LiteralPath $file | Select-Object Name,Length
  }
}
