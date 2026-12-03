# ============================================================
#  Republicar o Painel de Apadrinhamentos no Cloudflare Pages
#
#  Uso:
#    ./redeploy.ps1              -> so republica o site (rapido)
#    ./redeploy.ps1 -AtualizarDados  -> roda o etl.py (le a planilha,
#                                       regenera os dados) e depois publica
# ============================================================

param(
    [switch]$AtualizarDados
)

$ErrorActionPreference = "Stop"

if ($AtualizarDados) {
    Write-Host "`n[1/2] Atualizando dados a partir da planilha (python etl.py)..." -ForegroundColor Cyan
    python etl.py
    Write-Host "    Dados regenerados (suas marcacoes/backup foram preservados)." -ForegroundColor Green
}

Write-Host "`n[2/2] Publicando no Cloudflare Pages..." -ForegroundColor Cyan
# A pasta (painel) e o banco D1 vem do wrangler.toml, por isso nao passamos a pasta aqui.
wrangler pages deploy --project-name=apadrinhamento --branch=main --commit-dirty=true

Write-Host "`n==================================================" -ForegroundColor Green
Write-Host " PRONTO! Site atualizado:" -ForegroundColor Green
Write-Host "   https://apadrinhamento.pages.dev" -ForegroundColor Green
Write-Host "   (login: admin / senha no arquivo painel/_worker.js)" -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Green
