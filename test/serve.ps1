# Kleiner Webserver nur fuer lokale Tests: http://localhost:8766/test/
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$types = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8' }
$listener = New-Object Net.HttpListener
$listener.Prefixes.Add('http://localhost:8766/')
$listener.Start()
while ($true) {
  $context = $listener.GetContext()
  $path = $context.Request.Url.AbsolutePath
  if ($path.EndsWith('/')) { $path += 'index.html' }
  $file = [IO.Path]::GetFullPath((Join-Path $root $path.TrimStart('/')))
  $type = $types[[IO.Path]::GetExtension($file)]
  if ($type -and $file.StartsWith($root + '\') -and (Test-Path $file)) {
    $bytes = [IO.File]::ReadAllBytes($file)
    $context.Response.ContentType = $type
    $context.Response.Headers.Add('Cache-Control', 'no-store')
    $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  } else { $context.Response.StatusCode = 404 }
  $context.Response.Close()
}
