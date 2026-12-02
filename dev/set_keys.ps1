# 아직서울 - 인증키 넣기 창
# 키를 이 폴더의 .env 파일에만 저장한다. .env 는 GitHub 에 올라가지 않는다(.gitignore).
# 키 값은 화면에 보이지 않고, 상태 파일에는 결과만 남는다(키 값 없음).
# 빈 칸으로 둔 키는 지금 값을 그대로 둔다. 저장한 뒤 서버(node server.mjs)를 다시 켜야 반영된다.
#
#   powershell -ExecutionPolicy Bypass -File dev\set_keys.ps1 [-StatusFile 상태파일.json]
param([string]$StatusFile = "")

$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root ".env"
$utf8 = [System.Text.UTF8Encoding]::new($false)
$claudeModel = "claude-opus-5-5"

function Write-Status([hashtable]$s) {
    if (-not $StatusFile) { return }
    $s.at = (Get-Date).ToString("s")
    [System.IO.File]::WriteAllText($StatusFile, ($s | ConvertTo-Json -Compress), $utf8)
}
function Clean([string]$k) { return "$k".Trim().Trim('"').Trim("'").Trim() }

# Claude 키로 모델 정보를 읽어 본다 (돈이 들지 않는 호출)
function Test-ClaudeKey([string]$value) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        Invoke-RestMethod -Uri "https://api.anthropic.com/v1/models/$claudeModel" -TimeoutSec 25 `
            -Headers @{ "x-api-key" = $value; "anthropic-version" = "2023-06-01" } | Out-Null
        return "ok"
    } catch {
        $code = 0
        try { $code = [int]$_.Exception.Response.StatusCode } catch {}
        if ($code) { return "http:$code" }
        return "net"
    }
}

# 서울 열린데이터광장 키로 야경명소 6건을 받아 본다 (샘플 키는 5건까지만 되므로 6건이 오면 진짜 키)
function Test-SeoulKey([string]$value) {
    try {
        $r = Invoke-RestMethod -Uri "http://openapi.seoul.go.kr:8088/$value/json/viewNightSpot/1/6/" -TimeoutSec 25
        if ($r.PSObject.Properties.Name -contains "viewNightSpot") { return "ok" }
        $code = ""
        try { $code = "$($r.RESULT.CODE)" } catch {}
        if ($code -eq "INFO-100") { return "bad" }
        if ($code) { return "code:$code" }
        return "unknown"
    } catch {
        return "net"
    }
}

# .env 에서 주어진 이름의 줄만 바꾼다 (다른 줄은 그대로, 화면에 찍지 않는다)
function Save-EnvValues([hashtable]$values) {
    try {
        $lines = @()
        if (Test-Path $envFile) { $lines = @([System.IO.File]::ReadAllLines($envFile, $utf8)) }
        foreach ($name in $values.Keys) {
            $lines = @($lines | Where-Object { $_ -notmatch "^\s*$name\s*=" })
            $lines += "$name=$($values[$name])"
        }
        [System.IO.File]::WriteAllText($envFile, (($lines -join "`n") + "`n"), $utf8)
        return $true
    } catch { return $false }
}

$status = @{ ok = $false; claude = "skip"; seoul = "skip"; kakao = "skip"; saved = @() }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = "아직서울 - 인증키 넣기"
$form.Size = New-Object System.Drawing.Size(640, 400)
$form.StartPosition = "CenterScreen"
$form.TopMost = $true
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font("Malgun Gothic", 10)

$intro = New-Object System.Windows.Forms.Label
$intro.Text = "넣을 키만 붙여넣고 [저장]을 누르세요. 빈 칸은 지금 값을 그대로 둡니다. 키는 화면에 보이지 않고 이 PC 의 .env 파일에만 저장됩니다."
$intro.Location = New-Object System.Drawing.Point(20, 14)
$intro.Size = New-Object System.Drawing.Size(590, 44)
$form.Controls.Add($intro)

function Add-KeyRow([string]$label, [string]$hint, [int]$y) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $label
    $l.Location = New-Object System.Drawing.Point(20, ($y + 3))
    $l.Size = New-Object System.Drawing.Size(150, 24)
    $form.Controls.Add($l)

    $b = New-Object System.Windows.Forms.TextBox
    $b.UseSystemPasswordChar = $true
    $b.Location = New-Object System.Drawing.Point(175, $y)
    $b.Size = New-Object System.Drawing.Size(335, 28)
    $form.Controls.Add($b)

    $p = New-Object System.Windows.Forms.Button
    $p.Text = "붙여넣기"
    $p.Location = New-Object System.Drawing.Point(520, ($y - 2))
    $p.Size = New-Object System.Drawing.Size(90, 30)
    # 닫힌 범위(closure)에서는 위의 Clean 함수가 보이지 않으므로 여기서 직접 다듬는다
    $p.Add_Click({ try { $b.Text = ([System.Windows.Forms.Clipboard]::GetText()).Trim().Trim('"').Trim("'").Trim() } catch {} }.GetNewClosure())
    $form.Controls.Add($p)

    $h = New-Object System.Windows.Forms.Label
    $h.Text = $hint
    $h.ForeColor = "DimGray"
    $h.Font = New-Object System.Drawing.Font("Malgun Gothic", 8.5)
    $h.Location = New-Object System.Drawing.Point(175, ($y + 30))
    $h.Size = New-Object System.Drawing.Size(435, 20)
    $form.Controls.Add($h)
    return $b
}

$boxClaude = Add-KeyRow "Claude API 키" "추천 기능에 씁니다. platform.claude.com 의 API Keys 에서 만든 키 (sk-ant-...)" 68
$boxSeoul = Add-KeyRow "서울 열린데이터 키" "data.seoul.go.kr 인증키. 없으면 샘플 키로 항목마다 5건만 보입니다" 128
$boxKakao = Add-KeyRow "카카오맵 JavaScript 키" "developers.kakao.com 앱 키. 없으면 OpenStreetMap 지도로 보입니다" 188

$msg = New-Object System.Windows.Forms.Label
$msg.Location = New-Object System.Drawing.Point(20, 246)
$msg.Size = New-Object System.Drawing.Size(590, 62)
$msg.ForeColor = "DimGray"
$form.Controls.Add($msg)

$save = New-Object System.Windows.Forms.Button
$save.Text = "저장"
$save.Location = New-Object System.Drawing.Point(410, 314)
$save.Size = New-Object System.Drawing.Size(100, 34)
$form.Controls.Add($save)
$form.AcceptButton = $save

$close = New-Object System.Windows.Forms.Button
$close.Text = "닫기"
$close.Location = New-Object System.Drawing.Point(520, 314)
$close.Size = New-Object System.Drawing.Size(90, 34)
$close.Add_Click({ $form.Close() })
$form.Controls.Add($close)

$save.Add_Click({
    $claude = Clean $boxClaude.Text
    $seoul = Clean $boxSeoul.Text
    $kakao = Clean $boxKakao.Text
    $err = ""
    if (-not $claude -and -not $seoul -and -not $kakao) { $err = "넣을 키를 한 칸 이상 채워 주세요." }
    elseif ($claude -and $claude -match '^sk-ant-(admin|oat)') { $err = "Claude 키: 관리용·로그인용 키는 쓸 수 없어요. API Keys 에서 만든 키(sk-ant-api...)를 넣어 주세요." }
    elseif ($claude -and $claude -notmatch '^sk-ant-[A-Za-z0-9_\-]{20,}$') { $err = "Claude 키 모양이 아니에요. sk-ant- 로 시작하는 한 줄을 넣어 주세요." }
    elseif ($seoul -and $seoul -notmatch '^[A-Za-z0-9]{20,80}$') { $err = "서울 열린데이터 키 모양이 아니에요. 영문과 숫자로 된 한 줄을 넣어 주세요." }
    elseif ($kakao -and $kakao -notmatch '^[A-Za-z0-9]{20,64}$') { $err = "카카오맵 키 모양이 아니에요. 앱 키의 JavaScript 키 한 줄을 넣어 주세요." }
    if ($err) {
        $msg.ForeColor = "Firebrick"; $msg.Text = $err
        return
    }
    $save.Enabled = $false
    $msg.ForeColor = "DimGray"; $msg.Text = "확인하고 저장하는 중... (30초쯤)"
    $form.Refresh()
    try {
        $values = @{}
        $notes = @()
        if ($claude) {
            $t = Test-ClaudeKey $claude
            $status.claude = $t
            if ($t -eq "http:401") { $notes += "Claude 키: Anthropic 이 거절해 저장하지 않았어요." }
            else {
                $values["ANTHROPIC_API_KEY"] = $claude
                if ($t -eq "ok") { $notes += "Claude 키: 확인됨." } else { $notes += "Claude 키: 저장함 (이 PC 에서 확인은 못함: $t)." }
            }
        }
        if ($seoul) {
            $t = Test-SeoulKey $seoul
            $status.seoul = $t
            if ($t -eq "bad") { $notes += "서울 키: 유효하지 않다고 나와 저장하지 않았어요." }
            else {
                $values["SEOUL_API_KEY"] = $seoul
                if ($t -eq "ok") { $notes += "서울 키: 확인됨." } else { $notes += "서울 키: 저장함 (확인 결과: $t)." }
            }
        }
        if ($kakao) {
            $values["KAKAO_JS_KEY"] = $kakao
            $status.kakao = "saved"
            $notes += "카카오맵 키: 저장함 (사이트 도메인에 http://127.0.0.1:8797 등록 필요)."
        }
        if ($values.Count -eq 0) {
            $msg.ForeColor = "DarkOrange"
            $msg.Text = ($notes -join " ")
        } elseif (Save-EnvValues $values) {
            $status.saved = @($values.Keys)
            $status.ok = $true
            $boxClaude.Text = ""; $boxSeoul.Text = ""; $boxKakao.Text = ""
            $msg.ForeColor = "ForestGreen"
            $msg.Text = (($notes -join " ") + " 창을 닫으면 Claude 가 서버를 다시 켜고 확인합니다.")
            $close.Text = "완료 (닫기)"
            $close.Focus()
        } else {
            $status.file = "fail"
            $msg.ForeColor = "Firebrick"
            $msg.Text = ".env 파일에 저장하지 못했어요. 다시 눌러 주세요."
        }
    } catch {
        $status.error = $_.Exception.GetType().Name
        $msg.ForeColor = "Firebrick"; $msg.Text = "오류가 났어요. 다시 눌러 주세요."
    }
    $save.Enabled = $true
    $claude = ""; $seoul = ""; $kakao = ""
    Write-Status $status
})

$form.Add_Shown({
    $form.Activate()
    $boxClaude.Focus()
    $form.Refresh()
})
[void]$form.ShowDialog()
if (-not $status.ok -and -not $status.error) { $status.cancelled = $true }
Write-Status $status
