import type { Request, Response } from 'express';
import { createApiApp } from '../server.ts';

const app = createApiApp();

export default function handler(req: Request, res: Response) {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const routeParam = urlObj.searchParams.get('route') || urlObj.searchParams.get('path');
    if (routeParam) {
      const cleanRoute = routeParam.replace(/^\/+/, '');
      urlObj.searchParams.delete('route');
      urlObj.searchParams.delete('path');
      const searchStr = urlObj.search ? urlObj.search : '';
      req.url = `/api/${cleanRoute}${searchStr}`;
    } else if (urlObj.pathname === '/api/index' || urlObj.pathname === '/api/index.ts') {
      req.url = '/api/health';
    }
  } catch {
    // Fallback on URL parse error
  }
  return app(req, res);
}
