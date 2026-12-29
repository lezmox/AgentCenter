# Finds the newest pictures of the project and writes each, made small, as one line of output:
#   BILD <tab> path <tab> time in ms <tab> width <tab> height <tab> JPEG as base64
# and then, whenever it changed, which ones there are, the newest first:
#   LISTE <tab> path|time <tab> path|time ...
# Runs until the panel ends it, or until the program that started it is gone.
param([string]$Root, [int]$Wide = 800, [int]$Every = 5, [int]$Keep = 12, [switch]$Once)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName PresentationCore, WindowsBase
(Get-Process -Id $PID).PriorityClass = 'BelowNormal'

$skip = 'Binaries', 'Intermediate', 'DerivedDataCache', 'node_modules', 'Content', 'Engine', 'Cooked', 'StagedBuilds', 'Config', 'ShaderDebugInfo', 'Shaders', 'Autosaves', 'Logs', 'Crashes', 'Temp'
$not = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$skip | ForEach-Object { [void]$not.Add($_) }

function Find-Pictures {
    $found = New-Object Collections.ArrayList
    $todo = New-Object 'Collections.Generic.Stack[IO.DirectoryInfo]'
    $todo.Push([IO.DirectoryInfo]$Root)
    while ($todo.Count) {
        $dir = $todo.Pop()
        try {
            foreach ($f in $dir.EnumerateFiles()) { if ($f.Extension -in '.png', '.jpg', '.jpeg') { [void]$found.Add($f) } }
            foreach ($d in $dir.EnumerateDirectories()) {
                if ($d.Name[0] -ne '.' -and -not $not.Contains($d.Name) -and -not ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $todo.Push($d) }
            }
        } catch { }
    }
    $found | Sort-Object LastWriteTimeUtc -Descending
}

function Read-Small($file) {
    $stream = [IO.File]::Open($file.FullName, 'Open', 'Read', 'ReadWrite, Delete')
    try {
        $frame = [Windows.Media.Imaging.BitmapDecoder]::Create($stream, 'DelayCreation', 'None').Frames[0]
        $w = $frame.PixelWidth; $h = $frame.PixelHeight
        # Icons and textures (square, a power of two) are material, not pictures to look at.
        if ($w -lt 320 -or $h -lt 160 -or ($w -eq $h -and -not ($w -band ($w - 1)))) { return $null }
        $stream.Position = 0
        $small = New-Object Windows.Media.Imaging.BitmapImage
        $small.BeginInit()
        $small.CacheOption = 'OnLoad'
        $small.DecodePixelWidth = [Math]::Max(1, [int]($w * [Math]::Min(1.0, [Math]::Min($Wide / $w, 1000 / $h))))
        $small.StreamSource = $stream
        $small.EndInit()
    } finally { $stream.Dispose() }
    $plain = New-Object Windows.Media.Imaging.FormatConvertedBitmap $small, ([Windows.Media.PixelFormats]::Bgr24), $null, 0
    # The panel draws it within a drawing of at most 131072 characters: a busy picture is packed a little tighter.
    foreach ($quality in 86, 78, 68, 56, 42, 28) {
        $jpeg = New-Object Windows.Media.Imaging.JpegBitmapEncoder
        $jpeg.QualityLevel = $quality
        $jpeg.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($plain))
        $out = New-Object IO.MemoryStream
        $jpeg.Save($out)
        if ($out.Length -le 94000) { break }
    }
    [pscustomobject]@{ W = $w; H = $h; Data = [Convert]::ToBase64String($out.ToArray()) }
}

$parent = Get-Process -Id (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId -ErrorAction SilentlyContinue
$sent = @{}
$material = @{}
$told = ''
while ($true) {
    $took = [Diagnostics.Stopwatch]::StartNew()
    $list = @()
    $fresh = 0
    foreach ($file in Find-Pictures) {
        if ($list.Count -ge $Keep) { break }
        $ms = [DateTimeOffset]::new($file.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        $key = "$($file.FullName)|$ms"
        if ($material.ContainsKey($key)) { continue }
        if (-not $sent.ContainsKey($key)) {
            # A few each round: many new ones at once must not hold up the computer.
            if ($fresh -ge 4) { continue }
            # Still being written: the next round takes it.
            try { $small = Read-Small $file } catch { if ($Once) { throw }; continue }
            if (-not $small) { $material[$key] = 1; continue }
            [Console]::Out.WriteLine(('BILD', $file.FullName, $ms, $small.W, $small.H, $small.Data) -join "`t")
            $sent[$key] = 1
            $fresh++
        }
        $list += $key
    }
    $now = $list -join "`t"
    if ($now -ne $told) {
        [Console]::Out.WriteLine("LISTE`t$now")
        $told = $now
        foreach ($old in @($sent.Keys)) { if ($list -notcontains $old) { $sent.Remove($old) } }
    }
    if ($Once -or -not $parent -or $parent.HasExited) { break }
    # A large folder is looked through less often: the search is to take a tenth of the time at most.
    $pause = if ($fresh -ge 4) { 1 } else { [Math]::Max($Every, [Math]::Min(120, $took.Elapsed.TotalSeconds * 10)) }
    # Waited for, so that the end of the program that started it is heard at once.
    if ($parent.WaitForExit([int]($pause * 1000))) { break }
}
