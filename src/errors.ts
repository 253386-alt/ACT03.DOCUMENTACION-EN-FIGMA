import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, type ZodTypeAny, type z } from 'zod';

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function errorBody(error: ApiError, requestId?: string) {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
    ...(requestId ? { request_id: requestId } : {}),
  };
}

export function parse<T extends ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'La petición no cumple el contrato de entrada.', {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      })),
    });
  }
  return result.data;
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof ApiError) {
      request.log.info({ err: error, code: error.code }, 'request rejected');
      return reply.code(error.statusCode).send(errorBody(error, request.id));
    }
    if (error instanceof ZodError) {
      return reply.code(400).send(
        errorBody(
          new ApiError(400, 'VALIDATION_ERROR', 'La petición no cumple el contrato de entrada.', {
            issues: error.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          }),
          request.id,
        ),
      );
    }
    if ((error as FastifyError & { code?: string }).code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply
        .code(415)
        .send(errorBody(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Usa Content-Type: application/json.'), request.id));
    }
    if ((error as FastifyError & { statusCode?: number }).statusCode === 400) {
      return reply
        .code(400)
        .send(errorBody(new ApiError(400, 'INVALID_JSON', 'El cuerpo de la petición no es JSON válido.'), request.id));
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply
      .code(500)
      .send(errorBody(new ApiError(500, 'INTERNAL_ERROR', 'Error interno inesperado.'), request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    reply
      .code(404)
      .send(errorBody(new ApiError(404, 'ROUTE_NOT_FOUND', `No existe la ruta ${request.method} ${request.url}.`), request.id));
  });
}

export function headerValue(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}
