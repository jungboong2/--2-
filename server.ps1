# BioPosture AI - PowerShell Native Web Server
# This script hosts a simple HTTP static web server on http://localhost:8080
# It requires zero dependencies and works out of the box on Windows.

$port = 8080
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$port/")

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "  BioPosture AI Web Server Starting...   " -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan

try {
    $listener.Start()
    Write-Host "Server running at: http://localhost:$port/" -ForegroundColor Green
    Write-Host "Press Ctrl+C in this terminal to stop the server." -ForegroundColor Yellow
    Write-Host "-----------------------------------------"
    
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        
        $path = $request.Url.LocalPath
        if ($path -eq "/" -or $path -eq "") {
            $path = "/index.html"
        }
        
        # Construct absolute path safely
        $currentDir = Get-Location
        # Decode URL path (e.g. %20 -> space)
        $decodedPath = [System.Net.WebUtility]::UrlDecode($path)
        $localPath = Join-Path $currentDir $decodedPath
        
        if (Test-Path $localPath -PathType Leaf) {
            Write-Host "[200] Serving: $path" -ForegroundColor Gray
            $bytes = [System.IO.File]::ReadAllBytes($localPath)
            
            # Identify MIME types
            $ext = [System.IO.Path]::GetExtension($localPath).ToLower()
            $contentType = switch ($ext) {
                ".html" { "text/html; charset=utf-8" }
                ".css"  { "text/css; charset=utf-8" }
                ".js"   { "application/javascript; charset=utf-8" }
                ".png"  { "image/png" }
                ".jpg"  { "image/jpeg" }
                ".jpeg" { "image/jpeg" }
                ".svg"  { "image/svg+xml" }
                ".ico"  { "image/x-icon" }
                default { "application/octet-stream" }
            }
            
            $response.ContentType = $contentType
            $response.ContentLength64 = $bytes.Length
            
            # CORS headers to avoid any restriction
            $response.Headers.Add("Access-Control-Allow-Origin", "*")
            
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else {
            Write-Host "[404] Not Found: $path" -ForegroundColor Red
            $response.StatusCode = 404
            $errBytes = [System.Text.Encoding]::UTF8.GetBytes("404 File Not Found - BioPosture AI Server")
            $response.ContentType = "text/plain; charset=utf-8"
            $response.ContentLength64 = $errBytes.Length
            $response.OutputStream.Write($errBytes, 0, $errBytes.Length)
        }
        $response.OutputStream.Close()
    }
} catch {
    Write-Host "Error occurred: $_" -ForegroundColor Red
} finally {
    if ($listener.IsListening) {
        $listener.Stop()
    }
    Write-Host "Server stopped." -ForegroundColor Yellow
}
