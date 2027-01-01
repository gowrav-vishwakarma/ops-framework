import { ConflictException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseError, ForeignKeyConstraintError, UniqueConstraintError, ValidationError, ValidationErrorItem } from 'sequelize';
import { describe, expect, it, vi } from 'vitest';
import { databaseErrorAnswer, ErrorAnswerFilter } from './database-errors.js';

const pg = (fields: Record<string, unknown>) => Object.assign(new Error('pg says something internal'), fields);
const body = (error: unknown) => (databaseErrorAnswer(error) as HttpException).getResponse();

describe('database refusals as answers', () => {
  it('a duplicate names the field, never the company', () => {
    expect(body(new UniqueConstraintError({ fields: { name: 'Freight', companyId: 1 } } as never))).toEqual({ message: 'A record with these values already exists', errors: { name: ['Name already exists'] } });
  });

  it("a unique constraint the app names answers in the app's words, on its field; others stay generic", () => {
    const unique = [{ constraint: /^[A-Za-z]+_company_fy_([A-Za-z]+)_unique$/, field: (m: RegExpExecArray) => m[1]!, message: 'Number just taken: save again' }];
    const refused = (constraint: string) => new UniqueConstraintError({ parent: pg({ code: '23505', constraint }), fields: { companyId: 1, financialYear: '2026-27', invoiceNumber: 'SI-1' } } as never);
    expect((databaseErrorAnswer(refused('SalesInvoices_company_fy_invoiceNumber_unique'), unique) as HttpException).getResponse()).toEqual({ message: 'Number just taken: save again', errors: { invoiceNumber: ['Number just taken: save again'] } });
    expect((databaseErrorAnswer(refused('other_unique'), unique) as HttpException).getResponse()).toMatchObject({ message: 'A record with these values already exists' });
    const answers: Array<{ status: number; json: unknown }> = [];
    const res = { headersSent: false, status: (status: number) => ({ json: (json: unknown) => answers.push({ status, json }) }) };
    const filter = new ErrorAnswerFilter({ databaseErrors: { unique } });
    vi.spyOn((filter as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined);
    filter.catch(refused('Receipts_company_fy_receiptNo_unique'), { switchToHttp: () => ({ getResponse: () => res }) } as never);
    expect(answers).toEqual([{ status: 422, json: { message: 'Number just taken: save again', errors: { receiptNo: ['Number just taken: save again'] } } }]);
  });

  it('a link to a missing row names the field; a row in use cannot be removed', () => {
    const missing = new ForeignKeyConstraintError({ parent: pg({ detail: 'Key (accountGroupId)=(99) is not present in table "AccountGroups".' }) } as never);
    expect(body(missing)).toEqual({ message: 'Please fix the highlighted fields', errors: { accountGroupId: ['The chosen account group does not exist'] } });
    const inUse = new ForeignKeyConstraintError({ parent: pg({ detail: 'Key (id)=(5) is still referenced from table "Charges".', table: 'Charges' }) } as never);
    expect(databaseErrorAnswer(inUse)).toBeInstanceOf(ConflictException);
  });

  it('required, too long and badly formed values are field errors; a timeout and a deadlock say what to do', () => {
    const db = (code: string, column?: string) => new DatabaseError(pg({ code, column, sql: 'x' }) as never);
    expect(body(db('23502', 'hsnCode'))).toMatchObject({ errors: { hsnCode: ['Hsn code is required'] } });
    expect(body(db('22001', 'name'))).toMatchObject({ errors: { name: ['Name is too long'] } });
    expect(body(db('22P02'))).toMatchObject({ errors: { Error: ['A value is not in the right format'] } });
    expect(databaseErrorAnswer(db('57014'))).toBeInstanceOf(ServiceUnavailableException);
    expect(databaseErrorAnswer(db('40P01'))).toBeInstanceOf(ConflictException);
    expect(body(new ValidationError('x', [new (ValidationErrorItem as unknown as new (...args: unknown[]) => ValidationErrorItem)('name cannot be null', 'notNull violation', 'name', null)]))).toMatchObject({ errors: { name: ['name cannot be null'] } });
  });

  it('a refusal thrown as a bare text still carries a message: a body too large in plain words', () => {
    const answers: Array<{ status: number; json: unknown }> = [];
    const res = { headersSent: false, status: (status: number) => ({ json: (json: unknown) => answers.push({ status, json }) }) };
    const filter = new ErrorAnswerFilter();
    for (const thrown of [new HttpException('request entity too large', 413), new HttpException('Unexpected token', 400), new HttpException({ message: 'As thrown' }, 422)]) filter.catch(thrown, { switchToHttp: () => ({ getResponse: () => res }) } as never);
    expect(answers).toEqual([
      { status: 413, json: { statusCode: 413, message: 'This is too large to save at once' } },
      { status: 400, json: { statusCode: 400, message: 'Unexpected token' } },
      { status: 422, json: { message: 'As thrown' } },
    ]);
  });

  it('anything else is a 500 with a reference only; an HttpException passes as thrown', () => {
    const answers: Array<{ status: number; json: unknown }> = [];
    const res = { headersSent: false, status: (status: number) => ({ json: (json: unknown) => answers.push({ status, json }) }) };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as never;
    const filter = new ErrorAnswerFilter();
    vi.spyOn((filter as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => undefined);
    filter.catch(new TypeError('Cannot read properties of undefined (reading secretColumn)'), host);
    filter.catch(new NotFoundException('Charge not found'), host);
    expect(answers[0]!.status).toBe(500);
    expect(JSON.stringify(answers[0]!.json)).not.toMatch(/secretColumn|TypeError/);
    expect(answers[0]!.json).toMatchObject({ statusCode: 500, reference: expect.any(String) });
    expect(answers[1]).toEqual({ status: 404, json: expect.objectContaining({ message: 'Charge not found' }) });
  });
});
