# App de celular (Android)

Uma janela em tela cheia para o seu servidor MausBot. Sem navegador em volta, com ícone próprio.

- Na primeira vez ele pede o endereço do servidor (o que o Tailscale mostra para a VPS). Fica guardado só no celular.
- Microfone e câmera só são liberados para o seu servidor, e o Android pergunta antes.
- Para trocar o endereço: segure o botão Voltar, ou use "Trocar o endereço" na tela de erro.
- O APK sai em Releases do repositório, montado pelo GitHub (`.github/workflows/apk.yml`), só quando `mobile/` muda.
- Versão: `mobile/VERSAO`.
