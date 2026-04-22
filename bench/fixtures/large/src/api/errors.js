// Error class hierarchy. Handlers currently throw `new Error(...)` — prompt 9
// migrates them to these subclasses.

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

export class AuthError extends ApiError {
  constructor(code, message) {
    super(code, message);
    this.name = 'AuthError';
  }
}

export class NotFoundError extends ApiError {
  constructor(code, message) {
    super(code, message);
    this.name = 'NotFoundError';
  }
}

export class RateLimitError extends ApiError {
  constructor(code, message) {
    super(code, message);
    this.name = 'RateLimitError';
  }
}
