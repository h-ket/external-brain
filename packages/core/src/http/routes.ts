import type { ApiRequest } from '../lib/api';

type Handler = (request: ApiRequest, context: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;

import * as agenda from './routes/v1/agenda/route';
import * as login from './routes/v1/auth/login/route';
import * as logout from './routes/v1/auth/logout/route';
import * as me from './routes/v1/auth/me/route';
import * as capture from './routes/v1/capture/route';
import * as cards from './routes/v1/cards/route';
import * as card from './routes/v1/cards/[id]/route';
import * as cardPurge from './routes/v1/cards/[id]/purge/route';
import * as cardReprocess from './routes/v1/cards/[id]/reprocess/route';
import * as cardResetField from './routes/v1/cards/[id]/reset-field/route';
import * as cardRestore from './routes/v1/cards/[id]/restore/route';
import * as cardRetry from './routes/v1/cards/[id]/retry/route';
import * as revisionApply from './routes/v1/cards/[id]/revisions/[revId]/apply/route';
import * as revisionRestore from './routes/v1/cards/[id]/revisions/[revId]/restore/route';
import * as decision from './routes/v1/decisions/[id]/route';
import * as exportRoute from './routes/v1/export/route';
import * as health from './routes/v1/health/route';
import * as pending from './routes/v1/pending/route';
import * as rawItems from './routes/v1/raw-items/route';
import * as search from './routes/v1/search/route';
import * as modelSettings from './routes/v1/settings/model/route';
import * as modelTest from './routes/v1/settings/model/test/route';
import * as task from './routes/v1/tasks/[id]/route';
import * as tokens from './routes/v1/tokens/route';
import * as token from './routes/v1/tokens/[id]/route';
import * as trash from './routes/v1/trash/route';
import * as undo from './routes/v1/undo/route';

interface RouteDefinition {
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  methods: Record<string, Handler>;
}

function defineRoute(pattern: string, module: object, methods: string[]): RouteDefinition {
  const paramNames: string[] = [];
  const regexSource = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        paramNames.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  const mod = module as Record<string, unknown>;
  return {
    pattern,
    regex: new RegExp(`^${regexSource}/?$`),
    paramNames,
    methods: Object.fromEntries(methods.map((method) => [method, mod[method] as Handler])),
  };
}

/** Complete public Core API surface. Ordering is irrelevant because patterns are explicit. */
export const CORE_ROUTES: RouteDefinition[] = [
  defineRoute('/api/v1/agenda', agenda, ['GET']),
  defineRoute('/api/v1/auth/login', login, ['POST']),
  defineRoute('/api/v1/auth/logout', logout, ['POST']),
  defineRoute('/api/v1/auth/me', me, ['GET']),
  defineRoute('/api/v1/capture', capture, ['POST']),
  defineRoute('/api/v1/cards', cards, ['GET']),
  defineRoute('/api/v1/cards/:id', card, ['GET', 'PATCH', 'DELETE']),
  defineRoute('/api/v1/cards/:id/purge', cardPurge, ['DELETE']),
  defineRoute('/api/v1/cards/:id/reprocess', cardReprocess, ['POST']),
  defineRoute('/api/v1/cards/:id/reset-field', cardResetField, ['POST']),
  defineRoute('/api/v1/cards/:id/restore', cardRestore, ['POST']),
  defineRoute('/api/v1/cards/:id/retry', cardRetry, ['POST']),
  defineRoute('/api/v1/cards/:id/revisions/:revId/apply', revisionApply, ['POST']),
  defineRoute('/api/v1/cards/:id/revisions/:revId/restore', revisionRestore, ['POST']),
  defineRoute('/api/v1/decisions/:id', decision, ['PATCH']),
  defineRoute('/api/v1/export', exportRoute, ['GET']),
  defineRoute('/api/v1/health', health, ['GET']),
  defineRoute('/api/v1/pending', pending, ['GET']),
  defineRoute('/api/v1/raw-items', rawItems, ['POST']),
  defineRoute('/api/v1/search', search, ['GET']),
  defineRoute('/api/v1/settings/model', modelSettings, ['GET', 'PUT']),
  defineRoute('/api/v1/settings/model/test', modelTest, ['POST']),
  defineRoute('/api/v1/tasks/:id', task, ['PATCH']),
  defineRoute('/api/v1/tokens', tokens, ['GET', 'POST']),
  defineRoute('/api/v1/tokens/:id', token, ['DELETE']),
  defineRoute('/api/v1/trash', trash, ['GET']),
  defineRoute('/api/v1/undo', undo, ['POST']),
];
