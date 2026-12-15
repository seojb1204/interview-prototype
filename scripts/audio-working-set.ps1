# Offline Windows measurement. Only the worker and its explicitly reported
# decoder PIDs are sampled. The synthetic HTTP receiver is deliberately separate.
[CmdletBinding()]
param([ValidateRange(1,5)][int]$Runs = 3)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'test-results'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$node = (Get-Command node.exe).Source
if (-not $env:FFMPEG_PATH) { $env:FFMPEG_PATH = (Get-Command ffmpeg.exe).Source }

function Measure-InterviewAudio {
    param([int]$Seconds,[int]$Concurrency,[int]$Trial)
    $stem = Join-Path $out "working-set-$Seconds-$Concurrency-$Trial"
    $arguments = @('scripts/audio-benchmark.mjs','--retained','--loopback','--trace-decoders',"$Seconds","$Concurrency")
    $worker = Start-Process -FilePath $node -WorkingDirectory $root -ArgumentList $arguments -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput "$stem.json" -RedirectStandardError "$stem.log"
    $trace = Join-Path $out "decoders-$($worker.Id).txt"
    $decoders = @{}
    $peak = 0L
    $nodeAtPeak = 0L
    $maxActive = 0
    $samples = 0
    $decoderSamples = 0
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not $worker.HasExited) {
        if ([IO.File]::Exists($trace) -and $decoders.Count -lt $Concurrency -and
            [IO.File]::GetLastWriteTimeUtc($trace) -ge $worker.StartTime.ToUniversalTime()) {
            foreach ($number in [IO.File]::ReadAllLines($trace)) {
                if ($number -match '^\d+$' -and -not $decoders.ContainsKey($number)) {
                    try {
                        $decoder = [Diagnostics.Process]::GetProcessById([int]$number)
                        if ($decoder.ProcessName -eq 'ffmpeg' -and $decoder.StartTime -ge $worker.StartTime) {
                            $decoders[$number] = $decoder
                        }
                    } catch [System.ArgumentException] { }
                }
            }
        }
        $worker.Refresh()
        if ($worker.HasExited) { break }
        try { $base = $worker.WorkingSet64 } catch [System.InvalidOperationException] { break }
        $total = $base
        $active = 0
        foreach ($decoder in $decoders.Values) {
            $decoder.Refresh()
            if ($decoder.HasExited) { continue }
            try {
                $total += $decoder.WorkingSet64
                $active++
            } catch [System.InvalidOperationException] { }
        }
        if ($active -gt 0) { $decoderSamples++ }
        $maxActive = [Math]::Max($active,$maxActive)
        if ($total -gt $peak) { $peak = $total; $nodeAtPeak = $base }
        $samples++
        [Threading.Thread]::Sleep(4)
    }
    $worker.WaitForExit()
    if ($worker.ExitCode -ne 0) { throw "Worker stopped. See $stem.log" }
    if ($decoders.Count -ne $Concurrency -or $decoderSamples -eq 0) { throw 'Incomplete decoder sample' }
    $data = Get-Content -Raw -LiteralPath "$stem.json" | ConvertFrom-Json
    $result = [pscustomobject]@{
        seconds = $Seconds
        concurrency = $Concurrency
        trial = $Trial
        nodeMaxMiB = $data.peakMiB
        observedCombinedMiB = [Math]::Round($peak/1MB,2)
        observedNodeAtCombinedPeakMiB = [Math]::Round($nodeAtPeak/1MB,2)
        maxDecoders = $maxActive
        samples = $samples
        decoderSamples = $decoderSamples
        meanSampleIntervalMs = [Math]::Round($clock.Elapsed.TotalMilliseconds/$samples,2)
        finishMs = $data.finishMs
    }
    foreach ($decoder in $decoders.Values) { $decoder.Dispose() }
    $worker.Dispose()
    return $result
}

$measurements = foreach ($n in 1..$Runs) {
    Measure-InterviewAudio 90 1 $n
    Measure-InterviewAudio 600 1 $n
    Measure-InterviewAudio 600 2 $n
}
$measurements | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $out 'audio-working-set.json')
$measurements | Format-Table -AutoSize
