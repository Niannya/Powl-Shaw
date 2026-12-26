declare module "pagedjs" {
  export interface PagedFlowResult {
    readonly total?: number;
  }

  export interface PagedHandlerInstance {
    on?: (event: string, listener: (payload: unknown) => void) => void;
  }

  export type PagedHandlerConstructor = new (
    chunker: unknown,
    polisher: unknown,
    caller: unknown,
  ) => PagedHandlerInstance;

  export const registeredHandlers: readonly PagedHandlerConstructor[];

  export class Previewer {
    chunker: unknown;
    polisher: { destroy?: () => void };
    size: unknown;
    atpages?: unknown;
    emit?: (event: string, payload: unknown) => void;
    initializeHandlers: () => unknown;
    preview(
      content: DocumentFragment | HTMLElement | string,
      stylesheets?: readonly (string | Readonly<Record<string, string>>)[],
      renderTo?: HTMLElement,
    ): Promise<PagedFlowResult | undefined>;
  }
}
