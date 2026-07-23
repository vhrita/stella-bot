import { logger } from "./logger.js";
import { config, TIMEOUTS } from "./config.js";
import { StellaHttpClient } from "./http-client.js";
import { StellaError } from "./error-handler.js";
import { ProcessedImageData } from "./types.js";

/**
 * Espelha app/models.py:58-62 do vhxco-image-api
 */
interface ImageApiGenerateResponse {
  use_case: string;
  source: string;
  text: string | null;
  images: { b64: string; mime_type: string }[];
}

function buildErrorResult(
  type: NonNullable<ProcessedImageData["error"]>["type"],
  reason: string,
  prompt: string,
  requestId: string,
): ProcessedImageData {
  return {
    imageBuffer: null,
    type: "buffer",
    metadata: {
      model: "unknown",
      provider: "vhxco-image-api",
      executionTime: null,
      parameters: { size: "auto", steps: 0, cfg: 0, seed: null },
      prompt,
      requestId,
    },
    error: { type, reason },
  };
}

/**
 * Mapeia o detail de um 502 da image-api pra uma mensagem de usuário mais útil,
 * usando a mesma heurística da skill gerar-imagem (gerar_imagem.py:184-197).
 */
function map502Detail(detail: string): string {
  const lower = detail.toLowerCase();

  if (lower.includes("unauthenticated") || lower.includes("402")) {
    return "A fonte de imagem precisa de re-autenticação — o Vitor precisa renovar as credenciais.";
  }

  if (
    lower.includes("limit") &&
    (lower.includes("quota") || lower.includes("reset"))
  ) {
    return "Quota diária de imagens esgotada — tente mais tarde.";
  }

  return `Falha na geração pela fonte de imagem: ${detail.slice(0, 200)}`;
}

/**
 * Gera imagem via vhxco-image-api (use_case=general, Gemini web / Nano Banana).
 * SEMPRE resolve (nunca lança, nunca retorna null) — falha vem em `.error`,
 * pra não deixar o embed pendurado em "gerando…" (classe de bug do n8n.ts).
 */
export async function generateViaImageApi(
  prompt: string,
  requestId: string,
): Promise<ProcessedImageData> {
  if (!config.IMAGE_API_URL || !config.IMAGE_API_TOKEN) {
    return buildErrorResult(
      "api_error",
      "Image API não configurada",
      prompt,
      requestId,
    );
  }

  const startTime = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    TIMEOUTS.IMAGE_API_GENERATE,
  );

  try {
    logger.log(`☀️ Enviando prompt para vhxco-image-api: "${prompt}"`);

    // enableRetry=false é CRÍTICO: o retry automático do StellaHttpClient inclui
    // 502 no set de status retryable, e um 502 da image-api pode significar
    // "gerou e falhou depois" — retry silencioso duplicaria consumo de quota Gemini.
    const response = await StellaHttpClient.fetchWithErrorHandling(
      `${config.IMAGE_API_URL}/generate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.IMAGE_API_TOKEN}`,
        },
        body: JSON.stringify({ use_case: "general", prompt }),
        signal: controller.signal,
      },
      "Image API Generate",
      false,
    );

    clearTimeout(timeoutId);

    const data = (await response.json()) as ImageApiGenerateResponse;
    const executionTime = (Date.now() - startTime) / 1000;

    const b64 = data.images?.[0]?.b64;
    if (!b64) {
      logger.error("Resposta da image-api sem imagem:", data);
      return buildErrorResult(
        "api_error",
        "A fonte de imagem respondeu sem imagem.",
        prompt,
        requestId,
      );
    }

    const imageBuffer = Buffer.from(b64, "base64");
    const modelLabel =
      data.source === "gemini_web" ? "Nano Banana (Gemini)" : data.source;

    logger.log(
      `✅ Imagem gerada via image-api. Source: ${data.source}, Tempo: ${executionTime.toFixed(2)}s`,
    );

    return {
      imageBuffer,
      type: "base64",
      metadata: {
        model: modelLabel,
        provider: "vhxco-image-api",
        executionTime,
        parameters: { size: "auto", steps: 0, cfg: 0, seed: null },
        prompt,
        requestId,
      },
    };
  } catch (error) {
    clearTimeout(timeoutId);

    if (error instanceof Error && error.name === "AbortError") {
      logger.error(
        `Timeout na chamada à image-api (${TIMEOUTS.IMAGE_API_GENERATE}ms)`,
      );
      return buildErrorResult(
        "timeout",
        "A geração demorou muito para responder. Tente novamente.",
        prompt,
        requestId,
      );
    }

    if (error instanceof StellaError) {
      const statusCode = error.context.statusCode;

      if (statusCode === 401) {
        logger.error(
          "☀️ Token da Stella rejeitado pela image-api — rotação pendente? Conferir IMAGE_API_TOKEN (Stella) × IMAGE_API_TOKENS (serviço).",
        );
        return buildErrorResult(
          "api_error",
          "Serviço de imagem indisponível no momento.",
          prompt,
          requestId,
        );
      }

      if (statusCode === 501) {
        return buildErrorResult(
          "api_error",
          "Fonte solicitada ainda não disponível na image-api.",
          prompt,
          requestId,
        );
      }

      if (statusCode === 502) {
        const detail =
          (error.context.additionalData?.errorText as string) || error.message;
        return buildErrorResult(
          "api_error",
          map502Detail(detail),
          prompt,
          requestId,
        );
      }

      logger.error("Erro ao chamar image-api:", error.message);
      return buildErrorResult(
        "api_error",
        "Falha na comunicação com a fonte de imagem.",
        prompt,
        requestId,
      );
    }

    logger.error("Erro inesperado ao chamar image-api:", error);
    return buildErrorResult(
      "api_error",
      "Falha inesperada na geração da imagem.",
      prompt,
      requestId,
    );
  }
}
