# ============================================================
#  Deploy do Painel de Apadrinhamentos  ->  GitHub + Cloudflare
#  Rode no PowerShell, dentro da pasta do projeto:
#     ./deploy.ps1
# ============================================================

$ErrorActionPreference = "Stop"

Write-Host "`n[1/3] Enviando codigo para o GitHub (repo privado)..." -ForegroundColor Cyan
git push -u origin main
# -> Se abrir uma janela de login, entre como a conta Luisa-Jansen.

Write-Host "`n[2/3] Login no Cloudflare..." -ForegroundColor Cyan
Write-Host "    Vai abrir o navegador. Entre com luisafjansen@gmail.com e autorize." -ForegroundColor Yellow
wrangler logout
wrangler login
wrangler whoami

Write-Host "`n[3/3] Publicando o painel no Cloudflare Pages..." -ForegroundColor Cyan
# Publica o site (pasta painel/) + API do D1. A pasta e o banco vem do wrangler.toml.
wrangler pages deploy --project-name=apadrinhamento --commit-dirty=true

Write-Host "`n==================================================" -ForegroundColor Green
Write-Host " PRONTO! O site foi publicado." -ForegroundColor Green
Write-Host " URL provavel: https://apadrinhamento.pages.dev" -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Green
Write-Host "`n!! FALTA PROTEGER COM SENHA (essencial - tem dados pessoais) !!" -ForegroundColor Red
Write-Host @"

Passo final, no painel do Cloudflare (nao da pra automatizar aqui):
  1. Acesse  https://one.dash.cloudflare.com  (conta luisafjansen@gmail.com)
  2. Se pedir, ative o Zero Trust (plano Free, ate 50 usuarios, sem custo).
  3. Access -> Applications -> Add an application -> Self-hosted
       Application name: Apadrinhamento Abrigo
       Domain:          apadrinhamento.pages.dev
  4. Em Policies, crie uma politica:
       Action: Allow
       Include -> Emails: seu e-mail + e-mails do abrigo
  5. Salvar. Agora o site so abre apos login por e-mail autorizado.
"@ -ForegroundColor Yellow
