import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';

export interface RouteInfo {
  method: string;
  /** The full path without a leading slash, with parameters as `:name`. */
  path: string;
}

const join = (...parts: string[]): string => parts.flatMap((part) => part.split('/')).filter((part) => part !== '').join('/');

/** Every HTTP route of every controller in the running app, read from the decorators, so a route added later is covered without editing a list. */
export function listRoutes(app: INestApplication): RouteInfo[] {
  const reflector = new Reflector();
  const routes: RouteInfo[] = [];
  for (const module of app.get(ModulesContainer, { strict: false }).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype;
      if (!controller) continue;
      const base = reflector.get<string | string[] | undefined>(PATH_METADATA, controller);
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = (controller.prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const method = reflector.get<number | undefined>(METHOD_METADATA, handler);
        if (method === undefined) continue;
        const own = reflector.get<string | string[] | undefined>(PATH_METADATA, handler);
        routes.push({ method: RequestMethod[method] as string, path: join([base ?? ''].flat().join('/'), [own ?? ''].flat().join('/')) });
      }
    }
  }
  return routes;
}
