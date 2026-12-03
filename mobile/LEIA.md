# App de celular (Android)

Uma janela em tela cheia para o seu servidor MausBot. Sem navegador em volta, com ícone próprio.

- Na primeira vez ele pede o endereço do servidor (o que o Tailscale mostra para a VPS). Fica guardado só no celular.
- Microfone e câmera só são liberados para o seu servidor, e o Android pergunta antes.
- Para trocar o endereço: segure o botão Voltar, ou use "Trocar o endereço" na tela de erro.
- O APK sai em Releases do repositório, montado pelo GitHub (`.github/workflows/apk.yml`), só quando `mobile/` muda.
- Versão: `mobile/VERSAO`.
- Ligação com a tela apagada (0.2.0): quando uma ligação ou o Chat on está ligado, o app mantém microfone e som vivos com a tela apagada ou o app minimizado (`Ligacao.java`), e o aviso vira a ilha do sistema com o bichinho, Mudo e Desligar (`IlhaReal.java`). Fechar a janela (arrastar para fora) não derruba a ligação: a página fica viva atrás da ilha e volta ao abrir o app. Pausar ou desligar solta tudo. A página avisa o app por `src/lib/native-call.ts`.
- Chamar pela voz com o app fechado (0.3.0): com a orelhinha ligada, o app segue ouvindo "Chat on" e "nome on" com a tela apagada e a janela fechada, com um aviso fixo "Ouvindo" (Parar de ouvir). A escuta é a mesma da página (Vosk, no próprio celular); o app só mantém a página viva e o processador acordado enquanto ouve.
