# App de celular (Android)

Uma janela em tela cheia para o seu servidor MausBot. Sem navegador em volta, com ícone próprio.

- Na primeira vez ele pede o endereço do servidor (o que o Tailscale mostra para a VPS). Fica guardado só no celular.
- Microfone e câmera só são liberados para o seu servidor, e o Android pergunta antes.
- Para trocar o endereço: segure o botão Voltar, ou use "Trocar o endereço" na tela de erro.
- O APK sai em Releases do repositório, montado pelo GitHub (`.github/workflows/apk.yml`), só quando `mobile/` muda.
- Versão: `mobile/VERSAO`.
- Ligação com a tela apagada (0.2.0): quando uma ligação ou o Chat on está ligado, o app mantém microfone e som vivos com a tela apagada ou o app minimizado (`Ligacao.java`), e o aviso vira a ilha do sistema com o bichinho, Mudo e Desligar (`IlhaReal.java`). Fechar a janela (arrastar para fora) não derruba a ligação: a página fica viva atrás da ilha e volta ao abrir o app. Pausar ou desligar solta tudo. A página avisa o app por `src/lib/native-call.ts`.
- Chamar pela voz com o app fechado (0.3.0): com a orelhinha ligada, o app segue ouvindo "Chat on" e "nome on" com a tela apagada e a janela fechada, com um aviso fixo "Ouvindo" (Parar de ouvir). A escuta é a mesma da página (Vosk, no próprio celular); o app só mantém a página viva e o processador acordado enquanto ouve.
- Ilha do trabalho (0.3.1): quando um robô está trabalhando, a ilha mostra o bichinho com "Nome trabalhando" e o assunto; se pede aprovação, "Nome pede aprovação"; quando acaba, "Nome terminou" por uns segundos. Mesma notificação e mesma ilha da ligação (um dono só). Enquanto mostra, a página fica viva com a janela fechada, então um resultado que você pediu acorda o Chat on pausado e ele te chama.
- Rosto certo (0.3.2): a ilha e a notificação mostram o rosto do próprio robô (o bichinho ou a foto dele no app), igual ao ChatGroup. Na ligação com um robô, o rosto dele; no Chat on, o do chefe; no trabalho, o de quem trabalha. Cada rosto tem um nome de imagem próprio, para a ilha nunca mostrar um velho.
