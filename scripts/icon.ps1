# Draw the QueryPier mark at native icon sizes for Windows.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$dest=Join-Path $PSScriptRoot '../assets/app.ico'
$stream=[IO.File]::Create($dest)
$writer=[IO.BinaryWriter]::new($stream)
$sizes=@(16,24,32,48,64,128,256)
$offset=6 + 16*$sizes.Count
$writer.Write([uint16]0)
$writer.Write([uint16]1)
$writer.Write([uint16]$sizes.Count)
$frames=[Collections.Generic.List[byte[]]]::new()
foreach ($n in $sizes) {
    $bitmap=[Drawing.Bitmap]::new($n,$n)
    $g=[Drawing.Graphics]::FromImage($bitmap)
    $g.SmoothingMode='AntiAlias'
    $g.ScaleTransform(($n/32),($n/32))
    $polygon=[Drawing.PointF[]]@(
      [Drawing.PointF]::new(2,9), [Drawing.PointF]::new(16,1), [Drawing.PointF]::new(30,9),
      [Drawing.PointF]::new(30,23), [Drawing.PointF]::new(16,31), [Drawing.PointF]::new(2,23)
    )
    $fill=[Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Rectangle]::new(0,0,32,32),[Drawing.Color]::FromArgb(160,138,255),[Drawing.Color]::FromArgb(90,57,212),65.0)
    $g.FillPolygon($fill,$polygon)
    $pen=[Drawing.Pen]::new([Drawing.Color]::White,2.8)
    $pen.StartCap='Round'
    $pen.EndCap='Round'
    $g.DrawLine($pen,9,11,15,16)
    $g.DrawLine($pen,15,16,9,21)
    $g.DrawLine($pen,18,21,24,21)
    $buf=[IO.MemoryStream]::new()
    $bitmap.Save($buf,[Drawing.Imaging.ImageFormat]::Png)
    $frames.Add($buf.ToArray())
    $writer.Write([byte]($n%256))
    $writer.Write([byte]($n%256))
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$buf.Length)
    $writer.Write([uint32]$offset)
    $offset+=$buf.Length
    foreach($o in @($buf,$g,$pen,$fill,$bitmap)){$o.Dispose()}
}
foreach ($frame in $frames){$writer.Write($frame)}
$writer.Dispose()
$stream.Dispose()
