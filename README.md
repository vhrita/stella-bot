# ☀️ Stella Bot ✨

_Uma centelha de Sol para o servidor WINX._

---

## 🧚‍♀️ A Lenda do Grupo

Este projeto é uma homenagem mágica ao grupo de Discord **WINX**, um lugar onde amigos se reúnem para jogar e compartilhar histórias desde 2016. Para celebrar essa longa jornada de amizade, nossos bots são inspirados nas fadas que dão nome à nossa comunidade.

**Stella** é a nossa Fada do Sol Brilhante, trazendo luz, moda e criatividade para o servidor. Cada comando e cada resposta foram pensados para refletir sua personalidade radiante e seu poder mágico.

## ⚙️ Funcionalidades Mágicas

Stella possui múltiplas formas de canalizar a magia da criação, com fallback em cadeia:

### 🎨 Comandos de Geração de Imagens

- `/imagine [prompt] [engine] [quality] [size] [model]`
  - **Descrição:** A magia clássica da Stella! Crie imagens a partir de texto.
  - **Como funciona:** Por padrão usa a **Stella Cloud** (`vhxco-image-api`, Gemini/Nano Banana) — rápida e sem depender do PC do Vitor. A option `engine:local` força a IA local (PC gamer do Vitor) como override explícito. Se a fonte escolhida falhar/estiver offline, tenta a outra automaticamente (1 salto), e o **n8n** entra como fallback profundo — última tentativa quando as duas primeiras falham.
  - **`quality`/`size`/`model`** só valem para a IA local (a Stella Cloud ignora esses parâmetros).
  - **Throttle:** o caminho cloud tem limite de `IMAGE_RATE_LIMIT` imagens/hora por usuário (super users isentos).
  - **Ideal para:** Uso geral.

- `/imagine-pro [prompt] [model] [size] [steps] [cfg] [seed] [scheduler] ...`
  - **Descrição:** Geração avançada com controle total dos parâmetros técnicos (steps/CFG/seed/scheduler/enhancers), exclusiva da IA local — a Stella Cloud não aceita esses parâmetros.
  - **Como funciona:** Tenta o serviço local primeiro, com fallback para N8N quando offline.
  - **Ideal para:** Quando você quer controle fino sobre a geração.

- `/models`
  - **Descrição:** Lista os modelos de IA disponíveis no momento, de acordo com o que está online.

## 🛠️ Ingredientes Mágicos (Stack)

A magia da Stella é forjada com as seguintes tecnologias:

- **Node.js** & **TypeScript**
- **discord.js** para a conexão com o mundo do Discord
- **vhxco-image-api** como fonte primária de geração de imagens (cloud)
- **n8n** como fallback profundo de geração de imagens
- **Docker** para garantir que a magia funcione em qualquer lugar
- **pnpm** para um gerenciamento de feitiços (pacotes) eficiente

## 🚀 Como Lançar a Magia (Setup Local)

Para executar a Stella em seu ambiente local, siga estes passos:

1.  **Clone o repositório** e instale as dependências:

    ```bash
    pnpm install
    ```

2.  **Crie um arquivo `.env`** a partir do exemplo. Ele guardará os segredos da Stella:

    ```bash
    cp .env.example .env
    ```

3.  **Preencha o `.env`** com suas credenciais do Discord, da vhxco-image-api e (opcionalmente) do n8n/IA local.

4.  **Inicie o bot** em modo de desenvolvimento:
    ```bash
    pnpm dev
    ```

## 🐳 Magia em um Container (Docker)

Para uma experiência mais encantada e isolada, use o Docker:

1.  **Construa a imagem da Stella:**

    ```bash
    docker build -t stella-bot .
    ```

2.  **Execute o container:**
    ```bash
    docker run --rm --name stella-bot --env-file .env stella-bot
    ```

---

> ✨ _Que a luz de Stella sempre ilumine suas ideias!_ ✨
