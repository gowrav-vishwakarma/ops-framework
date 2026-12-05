import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { from, mergeMap, type Observable } from 'rxjs';
import { CompanyVersions } from './company-versions.js';
import { COMPANY_VERSION_HEADER } from './realtime.types.js';

/** Puts the company's version on every company request's response (`X-Company-Version`), from this process's copy. */
@Injectable()
export class CompanyVersionHeader implements NestInterceptor {
  constructor(private readonly versions: CompanyVersions) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const companyId = Number((http.getRequest<{ user?: { companyId?: number } }>().user ?? {}).companyId);
    if (!Number.isInteger(companyId) || companyId <= 0) return next.handle();
    return from(this.versions.current(companyId).catch(() => null)).pipe(
      mergeMap((version) => {
        const res = http.getResponse<Response>();
        if (version !== null && !res.headersSent) res.setHeader(COMPANY_VERSION_HEADER, String(version));
        return next.handle();
      }),
    );
  }
}
