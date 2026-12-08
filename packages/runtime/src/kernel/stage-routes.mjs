// While no administrator exists only the routes below answer. A change that adds management routes for database plugins appends their paths here.
import { defineRoute } from '../http/route.mjs';

export const SETUP_STAGE_PATHS = Object.freeze([
  '/health/live',
  '/health/ready',
  '/api/admin/probe',
  '/setup',
  '/api/setup/admin',
  '/api/auth/sign-in',
  '/api/auth/sign-out',
  '/api/plugins',
  '/api/plugins/:name/approval',
  '/api/plugins/:name/approve',
  '/api/plugins/:name/activate',
  '/api/plugins/:name/deactivate',
]);

export function restrictToStages(route, allowedInSetup = SETUP_STAGE_PATHS) {
  if (!route.stages.includes('setup') || allowedInSetup.includes(route.path)) return route;
  return defineRoute({ ...route, stages: route.stages.filter((stage) => stage !== 'setup') });
}

export function registerRoutes(layer, routes, allowedInSetup = SETUP_STAGE_PATHS) {
  layer.register(...routes.map((route) => restrictToStages(route, allowedInSetup)));
}
