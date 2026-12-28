import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import type { Response } from 'express';
import { ApiResponse } from '../types';

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<
  T,
  ApiResponse<T>
> {
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const ctx = context.switchToHttp();
    const response = ctx.getResponse<Response>();

    return next.handle().pipe(
      map((data: unknown) => {
        // If data is already structured with message/data fields
        if (
          data &&
          typeof data === 'object' &&
          'data' in data &&
          'message' in data
        ) {
          const payload = data as Record<string, unknown>;
          return {
            statusCode: response.statusCode,
            success: true,
            message:
              typeof payload.message === 'string'
                ? payload.message
                : 'Thành công',
            data: payload.data as T,
            meta: payload.meta as ApiResponse<T>['meta'],
          };
        }

        return {
          statusCode: response.statusCode,
          success: true,
          message: 'Thành công',
          data: (data !== undefined ? data : null) as T,
        };
      }),
    );
  }
}
