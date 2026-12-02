# MausBot na Hostinger

Este repositório é uma cópia do [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache 2.0) com três mudanças:

- **Chaves criptografadas.** Toda chave no `config.json` é gravada selada (AES-256-GCM, `server/config-secrets.ts`). A chave mestra é uma credencial do systemd, criptografada no disco. Quem copia a pasta de dados não consegue usar as chaves. Quem é root no servidor ainda consegue.
- **Pede antes de ação de risco.** O nível padrão de um bot novo é Perguntar, não Acesso total.
- **A Central toca.** Com `OMB_CENTRAL_URL` e o segredo, o servidor avisa a Central quando um bot começa, termina ou precisa de você (`server/central-ring.ts`).

O acesso é só pelo Tailscale: o firewall fecha tudo que vem da internet.

## Instalar

No terminal do VPS (Ubuntu 24.04), como root:

```sh
apt-get update && apt-get install -y gh
gh auth login
gh repo clone mathiassjesus1-spec/ia-chat /root/ia-chat -- --depth 1
bash /root/ia-chat/deploy/hostinger/instalar.sh
```

O instalador ainda não foi rodado num VPS de verdade. Rodar de novo atualiza para a versão mais nova do repositório.
