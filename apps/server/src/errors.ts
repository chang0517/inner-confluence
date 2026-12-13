export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code = 'error',
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (m: string, details?: unknown) => new HttpError(400, m, 'bad_request', details);
export const unauthorized = (m = '로그인이 필요합니다.') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = '권한이 없습니다.') => new HttpError(403, m, 'forbidden');
export const notFound = (m = '찾을 수 없습니다.') => new HttpError(404, m, 'not_found');
export const conflict = (m: string, details?: unknown) => new HttpError(409, m, 'conflict', details);
