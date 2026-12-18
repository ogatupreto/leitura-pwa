# Minhas Leituras — PWA Instalável + Google Sheets

Aplicativo web instalável (**PWA**) com interface mobile-first sincronizado em tempo real com a planilha **Leitura** no Google Sheets por meio de uma API JSON em **Google Apps Script (standalone)**.

## Recursos
- **PWA instalável real**: `manifest.webmanifest`, `Service Worker`, ícones próprios, modo tela cheia (`standalone`), suporte a Android e iOS.
- **Offline-first**: abre instantaneamente com o último cache salvo e enfileira alterações feitas sem internet para sincronizar automaticamente assim que a conexão voltar.
- **Sincronização em tempo real**: gravações no app refletem imediatamente na planilha; alterações feitas na planilha aparecem automaticamente no app (polling a cada 15s + ao voltar para a aba + botão manual).
- **Proteção e espelhamento de fórmulas**: escreve apenas nas colunas editáveis (`A`, `B`, `C`, `E`, `F`, `G`, `H`) e verifica se as colunas calculadas (`D`, `I`, `J`) possuem fórmula na linha de destino — se alguma estiver vazia, espelha automaticamente a fórmula da linha acima.
- **Segurança**: nenhuma URL ou PIN fica no código público do PWA; as credenciais são informadas na primeira abertura e salvas apenas no `localStorage` do seu celular.

---

## Como publicar o Backend (Google Apps Script — ~2 min)

1. Acesse [script.google.com](https://script.google.com) e clique em **Novo projeto**.
2. Renomeie o projeto para **Minhas Leituras API**.
3. Substitua todo o conteúdo de `Código.gs` pelo conteúdo de [`apps-script/Code.gs`](./apps-script/Code.gs) *(o `SPREADSHEET_ID` e a aba `linhas` precisam ser configurados)*.
4. Na variável `CONFIG`, troque o valor de `SPREADSHEET_ID` pelo ID real da planilha que vai utilizar. Faça uma cópia do modelo da planilha [AQUI](https://docs.google.com/spreadsheets/d/1DunYRJR0NV2R96T3gFNeQkEKJCniCg5fe2EPZAYl4f4/copy). 
A Id da planilha você encontra no link, no o trecho `https://...spreadsheets/d/ID_DA_PLANILHA/edit`
5. Na função `definirMeuPin()`, troque `'123456'` pelo seu **PIN pessoal** (mínimo 4 caracteres), salve (`Ctrl+S`), selecione **`definirMeuPin`** no menu superior e clique em **Executar** uma vez *(autorize o acesso à sua planilha quando solicitado)*.
6. Clique em **Implantar > Nova implantação**:
   - Tipo: **App da Web**
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa** *(o acesso real é protegido pelo seu PIN via `ScriptProperties`)*
7. Clique em **Implantar** e copie a **URL do app da Web** (termina em `/exec`).

## Como usar e instalar o PWA no celular

1. Abra a URL do **GitHub Pages** no navegador do celular (Chrome no Android ou Safari no iPhone).
2. Na tela inicial, cole a **URL do Apps Script (`/exec`)** e digite o **PIN** configurado no passo 4, depois toque em **Conectar planilha**.
3. **Instalar na tela inicial**:
   - **Android (Chrome)**: toque no ícone de instalar (seta para baixo no topo do app) ou no menu `⋮ > Instalar aplicativo`.
   - **iPhone (Safari)**: toque em **Compartilhar** (`↑`) e depois em **Adicionar à Tela de Início**.
