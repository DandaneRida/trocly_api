import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

/**
 * Normalizes HTTP, validation, and PostgreSQL/TypeORM errors into safe, consistent JSON responses
 * without leaking internal SQL queries or stack traces.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse();
    const req = ctx.getRequest();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null) {
        return res.status(status).json(body);
      }
      return res.status(status).json({
        statusCode: status,
        message: body,
        path: req?.url,
      });
    }

    if (exception instanceof QueryFailedError) {
      const pgCode = (exception as any)?.driverError?.code || (exception as any)?.code;
      if (pgCode === '23505') {
        return res.status(HttpStatus.CONFLICT).json({
          statusCode: HttpStatus.CONFLICT,
          message: 'Cette ressource existe déjà (conflit d’unicité).',
        });
      }
      if (pgCode === '22P02' || pgCode === '23502' || pgCode === '23503') {
        return res.status(HttpStatus.BAD_REQUEST).json({
          statusCode: HttpStatus.BAD_REQUEST,
          message: 'Paramètre ou référence de données invalide.',
        });
      }
    }

    this.logger.error(
      `Unhandled error on ${req?.method} ${req?.url}: ${(exception as any)?.message || exception}`,
    );

    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Erreur interne du serveur. Veuillez réessayer.',
    });
  }
}
