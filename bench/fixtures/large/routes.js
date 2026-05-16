// Route table wired up by a toy server. Prompt 14 adds a /healthz entry here.

import { getUser, submitForm, deleteUser } from './src/api/handlers.js';
import { authMiddleware, rateLimitMiddleware } from './src/api/middleware.js';

export const middleware = [authMiddleware, rateLimitMiddleware];

export const routes = [
  { method: 'GET',    path: '/api/users/:id', handler: getUser },
  { method: 'POST',   path: '/api/submit',    handler: submitForm },
  { method: 'DELETE', path: '/api/users/:id', handler: deleteUser },
];
