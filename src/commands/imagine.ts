import {
  SlashCommandBuilder,
  CommandInteraction,
  AttachmentBuilder,
  EmbedBuilder,
  ComponentType,
} from "discord.js";
import { generateImage } from "../core/n8n.js";
import { generateViaImageApi } from "../core/image-api.js";
import {
  isLocalAIOnline,
  getAvailableModels,
  generateImageLocalWithProgressAndMonitor,
  buildLocalRequest,
  cancelLocalTask,
} from "../core/local-ai.js";
import { logger } from "../core/logger.js";

// Registro de carregamento do módulo para debug
logger.info("🚀 Módulo imagine.ts carregado com sucesso");
import {
  createErrorEmbed,
  createImageEmbed,
  createWarningEmbed,
} from "../core/embeds.js";
import { TaskProgressMonitor } from "../core/types.js";
import { CommandProgressHandler } from "../core/command-progress-handler.js";
import { CommandUtils } from "../core/command-utils.js";
import { config, hasImageApi } from "../core/config.js";
import { isSuperUser } from "../core/utils.js";
import { consume as consumeRateLimit } from "../core/rate-limiter.js";

type Engine = "cloud" | "local" | null;

export const command = {
  data: new SlashCommandBuilder()
    .setName("imagine")
    .setDescription(
      "✨ Cria uma imagem a partir de um texto, com a luz de Stella!",
    )
    .addStringOption((option) =>
      option
        .setName("prompt")
        .setDescription("A sua ideia para a imagem (em inglês)")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("engine")
        .setDescription("Motor de geração (padrão: Stella Cloud)")
        .setRequired(false)
        .addChoices(
          { name: "☀️ Stella Cloud (padrão)", value: "cloud" },
          { name: "🖥️ IA Local (PC do Vitor)", value: "local" },
        ),
    )
    .addStringOption((option) =>
      option
        .setName("quality")
        .setDescription("Qualidade da geração (só IA local; padrão: balanced)")
        .setRequired(false)
        .addChoices(
          { name: "⚡ Rápida (10 steps)", value: "fast" },
          { name: "⚖️ Balanceada (20 steps)", value: "balanced" },
          { name: "💎 Alta (30 steps)", value: "high" },
        ),
    )
    .addStringOption((option) =>
      option
        .setName("size")
        .setDescription("Tamanho da imagem (só IA local; padrão: 1024x1024)")
        .setRequired(false)
        .addChoices(
          { name: "📱 Quadrado - 512x512", value: "512x512" },
          { name: "🖼️ Quadrado HD - 1024x1024", value: "1024x1024" },
          { name: "📐 Paisagem - 1152x896", value: "1152x896" },
          { name: "📏 Retrato - 896x1152", value: "896x1152" },
        ),
    )
    .addStringOption((option) =>
      option
        .setName("model")
        .setDescription(
          "Modelo de IA (só IA local; use /models para ver disponíveis ou deixe vazio para auto)",
        )
        .setRequired(false),
    ),

  async execute(interaction: CommandInteraction) {
    if (!interaction.isChatInputCommand()) return;

    const prompt = interaction.options.getString("prompt", true);
    const engine = interaction.options.getString("engine") as Engine;
    const quality = interaction.options.getString("quality") as
      | "fast"
      | "balanced"
      | "high"
      | null;
    const size = interaction.options.getString("size");
    const model = interaction.options.getString("model");
    const { user } = interaction;

    // Validar prompt usando utilitários
    const validation = CommandUtils.validatePrompt(prompt);
    if (!validation.valid) {
      const errorEmbed = createErrorEmbed(validation.reason!);
      await CommandUtils.safeReply(interaction, errorEmbed, false);
      return;
    }

    // Configurações de qualidade usando utilitários (só valem pra IA local)
    const qualitySettings = CommandUtils.getQualitySettings(
      quality || "balanced",
    );
    const { width, height } = CommandUtils.parseDimensions(
      size || qualitySettings.size,
    );

    // Resposta inicial usando handler centralizado
    const loadingEmbed = CommandProgressHandler.createLoadingEmbed(
      prompt,
      user.username,
      user.displayAvatarURL(),
    );

    await interaction.reply({ embeds: [loadingEmbed] });

    try {
      // Override explícito do usuário: engine=local tenta a IA local primeiro
      if (engine === "local") {
        const localOnline = await isLocalAIOnline();

        if (localOnline) {
          await this.generateWithLocalAI(interaction, {
            prompt,
            width,
            height,
            qualitySettings,
            model,
            user,
            loadingEmbed,
          });
          return;
        }

        loadingEmbed.setDescription(
          `**Prompt:** ${prompt}\n\n🖥️ IA local offline\n☀️ Usando Stella Cloud...`,
        );
        await interaction.editReply({ embeds: [loadingEmbed] });
      }

      // Caminho cloud: primário por padrão, ou fallback de quando engine=local está offline
      if (hasImageApi) {
        const cloudResult = await this.tryCloudGeneration(
          interaction,
          prompt,
          user,
          loadingEmbed,
        );

        if (cloudResult === "throttled") {
          return;
        }

        if (!cloudResult.error) {
          await this.handleSuccessfulGeneration(
            interaction,
            cloudResult,
            prompt,
            user,
          );
          return;
        }

        logger.warn(`☀️ Stella Cloud falhou: ${cloudResult.error.reason}`);

        // Fallback mútuo de 1 salto: tenta IA local, se ainda não foi tentada e está online
        if (engine !== "local") {
          const localOnline = await isLocalAIOnline();

          if (localOnline) {
            loadingEmbed.setDescription(
              `**Prompt:** ${prompt}\n\n☀️ Stella Cloud indisponível\n🖥️ Tentando IA local...`,
            );
            await interaction.editReply({ embeds: [loadingEmbed] });

            await this.generateWithLocalAI(interaction, {
              prompt,
              width,
              height,
              qualitySettings,
              model,
              user,
              loadingEmbed,
            });
            return;
          }
        }

        // Fallback profundo: n8n (última tentativa, quando image-api E Local AI falharam/offline)
        await this.generateWithN8NFallback(interaction, {
          prompt,
          width,
          height,
          qualitySettings,
          user,
          loadingEmbed,
        });
        return;
      }

      // Image API não configurada: comportamento legado (Local AI -> n8n)
      const localOnline = await isLocalAIOnline();

      if (localOnline) {
        const updatedEmbed = CommandProgressHandler.updateEmbedForLocalService(
          loadingEmbed,
          prompt,
        );
        await interaction.editReply({ embeds: [updatedEmbed] });

        await this.generateWithLocalAI(interaction, {
          prompt,
          width,
          height,
          qualitySettings,
          model,
          user,
          loadingEmbed,
        });
      } else {
        await this.generateWithN8NFallback(interaction, {
          prompt,
          width,
          height,
          qualitySettings,
          user,
          loadingEmbed,
        });
      }
    } catch (error) {
      await this.handleGenerationError(interaction, error, true);
    }
  },

  /**
   * Tenta gerar via vhxco-image-api, aplicando o throttle por-usuário antes.
   * Retorna 'throttled' quando o limite foi atingido (já respondeu ao usuário).
   */
  async tryCloudGeneration(
    interaction: CommandInteraction,
    prompt: string,
    user: any,
    loadingEmbed: EmbedBuilder,
  ) {
    if (!isSuperUser(user) && config.IMAGE_RATE_LIMIT > 0) {
      const rateLimit = consumeRateLimit(user.id);

      if (!rateLimit.allowed) {
        const minutes = Math.max(1, Math.ceil(rateLimit.retryAfterSec / 60));
        const warningEmbed = createWarningEmbed(
          `☀️ Calma, pequena fada! Limite de ${config.IMAGE_RATE_LIMIT} imagens por hora atingido. Tente de novo em ~${minutes}min.`,
        );
        await interaction.editReply({ embeds: [warningEmbed], components: [] });
        return "throttled" as const;
      }
    }

    const cloudEmbed = CommandProgressHandler.updateEmbedForImageApi(
      loadingEmbed,
      prompt,
    );
    await interaction.editReply({ embeds: [cloudEmbed] });

    return generateViaImageApi(prompt, CommandUtils.generateRequestId());
  },

  async generateWithLocalAI(
    interaction: CommandInteraction,
    params: {
      prompt: string;
      width: number;
      height: number;
      qualitySettings: any;
      model: string | null;
      user: any;
      loadingEmbed: EmbedBuilder;
    },
  ) {
    const {
      prompt,
      width,
      height,
      qualitySettings,
      model,
      user,
      loadingEmbed,
    } = params;

    try {
      // Buscar modelos disponíveis
      const availableModels = await getAvailableModels();
      const selectedModel =
        model ||
        (availableModels.length > 0
          ? availableModels[0].slug
          : "stable-diffusion-v1.5");

      const request = buildLocalRequest(prompt, selectedModel, {
        width,
        height,
        num_inference_steps: qualitySettings.steps,
        guidance_scale: qualitySettings.guidance,
        use_attention_slicing: true,
        use_vae_slicing: true,
      });

      // Criar botão de cancelamento
      const row = CommandProgressHandler.createCancelButton();

      const currentTaskId: string | null = null;
      let cancelled = false;
      let monitor: TaskProgressMonitor | null = null;

      // Callback de progresso usando handler centralizado
      const progressCallback = CommandProgressHandler.createProgressCallback(
        interaction,
        loadingEmbed,
        () => currentTaskId,
        (value: boolean) => {
          cancelled = value;
        },
        () => cancelled,
      );

      // Atualizar com botão de cancelamento
      await interaction.editReply({
        embeds: [loadingEmbed],
        components: [row],
      });

      // Executar geração
      const { data: result, monitor: progressMonitor } =
        await generateImageLocalWithProgressAndMonitor(
          request,
          progressCallback,
        );
      monitor = progressMonitor;

      // Configurar coletor para cancelamento
      const collector = interaction.channel?.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time: 300000, // 5 minutos
      });

      collector?.on("collect", async (buttonInteraction) => {
        if (
          buttonInteraction.customId === "cancel_generation" &&
          buttonInteraction.user.id === user.id
        ) {
          cancelled = true;

          if (currentTaskId && monitor) {
            await cancelLocalTask(currentTaskId);
            monitor.forceStop();
          }

          const cancelEmbed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle("🚫 Geração Cancelada")
            .setDescription(
              `**Prompt:** ${prompt}\n\n🚫 Operação cancelada pelo usuário.`,
            )
            .setTimestamp()
            .setFooter({
              text: `Cancelado por ${user.username}`,
              iconURL: user.displayAvatarURL(),
            });

          await buttonInteraction.update({
            embeds: [cancelEmbed],
            components: [],
          });
        }
      });

      // Processar resultado
      if (result && !cancelled) {
        if (result.error) {
          if (result.error.type !== "cancelled") {
            const errorEmbed = createErrorEmbed(result.error.reason);
            await interaction.editReply({
              embeds: [errorEmbed],
              components: [],
            });
          }
        } else {
          await this.handleSuccessfulGeneration(
            interaction,
            result,
            prompt,
            user,
          );
        }
      }
    } catch (error) {
      await this.handleGenerationError(interaction, error, true);
    }
  },

  /**
   * Atualiza o embed pro estado de fallback profundo e dispara o n8n.
   */
  async generateWithN8NFallback(
    interaction: CommandInteraction,
    params: {
      prompt: string;
      width: number;
      height: number;
      qualitySettings: any;
      user: any;
      loadingEmbed: EmbedBuilder;
    },
  ) {
    const { prompt, width, height, qualitySettings, user, loadingEmbed } =
      params;

    const fallbackEmbed = CommandProgressHandler.updateEmbedForN8NFallback(
      loadingEmbed,
      prompt,
    );
    await interaction.editReply({ embeds: [fallbackEmbed] });

    await this.generateWithN8N(interaction, {
      prompt,
      width,
      height,
      qualitySettings,
      user,
    });
  },

  async generateWithN8N(
    interaction: CommandInteraction,
    params: {
      prompt: string;
      width: number;
      height: number;
      qualitySettings: any;
      user: any;
    },
  ) {
    const { prompt, width, height, qualitySettings, user } = params;

    // Payload para N8N
    const payload = {
      prompt,
      image_size: `${width}x${height}`,
      num_inference_steps: qualitySettings.steps,
      guidance_scale: qualitySettings.guidance,
      userId: user.id,
      channelId: interaction.channelId || "",
      request_id: CommandUtils.generateRequestId(),
    };

    const result = await generateImage(payload);

    if (result) {
      await this.handleSuccessfulGeneration(interaction, result, prompt, user);
    } else {
      // n8n.ts retorna null em falha — evita deixar o embed pendurado em "gerando…"
      const errorEmbed = createErrorEmbed(
        "☁️ Nenhuma fonte de geração conseguiu atender seu pedido no momento. Tente novamente em alguns minutos.",
      );
      await interaction.editReply({ embeds: [errorEmbed], components: [] });
    }
  },

  async handleSuccessfulGeneration(
    interaction: CommandInteraction,
    result: any,
    prompt: string,
    user: any,
  ) {
    try {
      const embed = createImageEmbed(
        user.username,
        user.displayAvatarURL(),
        result.metadata,
      );

      logger.debug("Resultado da geração:", {
        hasImageBuffer: !!result.imageBuffer,
        hasImageUrl: !!result.imageUrl,
        type: result.type,
      });

      if (result.imageBuffer) {
        logger.info("📎 Anexando imagem como arquivo");
        const attachment = new AttachmentBuilder(result.imageBuffer, {
          name: "stella-image.png",
        });
        await interaction.editReply({
          embeds: [embed],
          files: [attachment],
          components: [],
        });
      } else if (result.imageUrl) {
        logger.info("🔗 Exibindo imagem por URL");
        embed.setImage(result.imageUrl);
        await interaction.editReply({ embeds: [embed], components: [] });
      } else {
        logger.warn("⚠️ Nenhuma imagem disponível");
        await interaction.editReply({ embeds: [embed], components: [] });
      }
    } catch (error) {
      await this.handleGenerationError(interaction, error, true);
    }
  },

  async handleGenerationError(
    interaction: CommandInteraction,
    error: unknown,
    hasReplied: boolean,
  ) {
    logger.error("Erro na geração de imagem:", error);
    const errorMessage = CommandUtils.getErrorMessage(error);
    const errorEmbed = createErrorEmbed(errorMessage);
    await CommandUtils.safeReply(interaction, errorEmbed, hasReplied);
  },
};
