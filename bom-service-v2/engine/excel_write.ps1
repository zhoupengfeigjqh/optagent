param([Parameter(Mandatory=$true)][string]$PlanPath)
$ErrorActionPreference = 'Stop'
$plan = Get-Content -LiteralPath $PlanPath -Raw -Encoding UTF8 | ConvertFrom-Json
$excel = $null
$book = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3
    # 必须可写打开：只读工作簿上的 Font.Color / Interior 等格式设置会被忽略。
    # 原文件不会被改动——下面立刻 SaveAs 到输出副本。
    $book = $excel.Workbooks.Open($plan.input, 0, $false)
    $book.SaveAs($plan.output, 51)
    $sheet = $book.Worksheets.Item($plan.sheet)
    $operations = @($plan.operations | Sort-Object -Property after_row -Descending)
    foreach ($op in $operations) {
        $rows = @($op.rows)
        $risks = @($op.risks)
        for ($i = $rows.Count - 1; $i -ge 0; $i--) {
            $at = [int]$op.after_row + 1
            [void]$sheet.Rows.Item($at).Insert()
            $cells = @($rows[$i])
            for ($c = 0; $c -lt $cells.Count; $c++) {
                $v = $cells[$c]
                if ($null -ne $v -and "$v" -ne '') {
                    $cell = $sheet.Cells.Item($at, $c + 1)
                    if ($v -is [string]) { $cell.NumberFormat = '@'; $cell.Value2 = $v }
                    elseif ($v -is [bool]) { $cell.Value2 = [bool]$v }
                    else { $cell.Value2 = [double]$v }
                }
            }
            if ($risks.Count -gt $i -and $risks[$i] -and $cells.Count -gt 0) {
                # 有风险但已写入的行：整行红字
                $sheet.Range($sheet.Cells.Item($at, 1), $sheet.Cells.Item($at, $cells.Count)).Font.Color = 255
            }
        }
    }
    if ($null -ne $plan.issues) {
        $base = if ($plan.issue_sheet) { [string]$plan.issue_sheet } else { '问题清单' }
        $name = $base
        $index = 2
        while ($true) {
            $taken = $false
            foreach ($item in $book.Worksheets) { if ($item.Name -eq $name) { $taken = $true; break } }
            if (-not $taken) { break }
            $name = "$base ($index)"
            $index++
        }
        $last = $book.Worksheets.Item($book.Worksheets.Count)
        $ws = $book.Worksheets.Add([System.Reflection.Missing]::Value, $last)
        $ws.Name = $name
        $rows = @($plan.issues)
        $cols = @($rows[0]).Count
        for ($r = 0; $r -lt $rows.Count; $r++) {
            $values = @($rows[$r])
            for ($c = 0; $c -lt $values.Count; $c++) {
                $v = $values[$c]
                if ($null -eq $v -or "$v" -eq '') { continue }
                $cell = $ws.Cells.Item($r + 1, $c + 1)
                if ($v -is [bool]) { $cell.Value2 = [bool]$v }
                elseif ($v -is [string]) { $cell.NumberFormat = '@'; $cell.Value2 = $v }
                else { $cell.Value2 = [double]$v }
            }
        }
        $ws.Rows.Item(1).Font.Bold = $true
        $widths = @(24, 12, 36, 18, 20, 12)
        for ($c = 1; $c -le $cols; $c++) { $ws.Columns.Item($c).ColumnWidth = $widths[$c - 1] }
        # 新建 sheet 的缩放可能沿用上一张表的视图；钉成 100% 再切回主表
        $ws.Activate()
        $excel.ActiveWindow.Zoom = 100
        $sheet.Activate()
    }
    $book.Save()
    Write-Output 'OK'
} catch {
    Write-Error $_.ScriptStackTrace -ErrorAction Continue
    throw
} finally {
    if ($null -ne $book) { $book.Close($false) }
    if ($null -ne $excel) { $excel.Quit(); [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel) }
}
