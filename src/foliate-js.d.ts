declare module "foliate-js/epub.js" {
  export interface EpubLoader {
    entries?: Array<{ filename: string; size?: number }>;
    loadText: (name: string) => Promise<string | null>;
    loadBlob: (name: string, type?: string) => Promise<Blob | null>;
    getSize: (name: string) => number;
    sha1?: (str: string) => Promise<Uint8Array>;
  }

  export interface EpubSection {
    id: string;
    load: () => Promise<string | null>;
    unload?: () => void;
    createDocument?: () => Promise<Document>;
    size: number;
    cfi?: string;
    linear?: string;
    pageSpread?: "left" | "right" | "center";
    resolveHref?: (href: string) => string;
  }

  export interface EpubTocItem {
    label?: string;
    href?: string | null;
    subitems?: EpubTocItem[] | null;
  }

  export interface EpubBook {
    sections: EpubSection[];
    metadata?: {
      title?: string | Record<string, string>;
      language?: string | string[];
    };
    rendition?: {
      layout?: string;
      spread?: string;
      viewport?: string | { width: string; height: string };
    };
    dir?: string;
    resources?: {
      opf?: Document;
    };
    transformTarget?: EventTarget;
    toc?: EpubTocItem[] | null;
    resolveHref?: (href: string) => { index: number; anchor?: (doc: Document) => unknown } | null;
    resolveCFI?: (cfi: string) => { index: number; anchor?: (doc: Document) => unknown } | null;
    splitTOCHref?: (href: string) => [string, string?];
    isExternal?: (uri: string) => boolean;
    destroy: () => void;
  }

  export class EPUB {
    constructor(loader: EpubLoader);
    init(): Promise<EpubBook>;
  }
}

declare module "foliate-js/epubcfi.js" {
  export const isCFI: RegExp;
  export function joinIndir(...cfis: string[]): string;
  export function fromRange(range: Range, filter?: (node: Node) => number): string;
  export function toRange(doc: Document, parts: unknown, filter?: (node: Node) => number): Range;
}
