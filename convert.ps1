
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$files = Get-ChildItem "D:/FLOWMIND/" -Filter "*.doc" | Where-Object { $_.Extension -eq ".doc" }
foreach ($file in $files) {
    try {
        $doc = $word.Documents.Open($file.FullName)
        $docxPath = $file.FullName + "x"
        $doc.SaveAs([ref]$docxPath, [ref]16)
        $doc.Close()
        Write-Host "Converted $($file.Name) to docx"
    } catch {
        Write-Host "Exception: $_"
    }
}
$word.Quit()

