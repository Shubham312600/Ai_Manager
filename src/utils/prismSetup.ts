import Prism from 'prismjs';

// Ensure globalThis.Prism is defined BEFORE any Prism language component evaluates.
// Prevents Vite 8 / Rolldown production bundles from throwing "ReferenceError: Prism is not defined"
// when static side-effect imports of legacy UMD/IIFE prismjs components get hoisted before CJS init.
(globalThis as unknown as { Prism?: typeof Prism }).Prism = Prism;

let loadPromise: Promise<void> | null = null;

export function ensurePrismLanguagesLoaded(): Promise<void> {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    // Stage 1: base grammars required by dependent languages
    await Promise.allSettled([
      import('prismjs/components/prism-clike'),
      import('prismjs/components/prism-markup'),
      import('prismjs/components/prism-javascript'),
      import('prismjs/components/prism-css'),
    ]);

    // Stage 2: languages extending clike / javascript / markup
    await Promise.allSettled([
      import('prismjs/components/prism-c'),
      import('prismjs/components/prism-typescript'),
      import('prismjs/components/prism-json'),
      import('prismjs/components/prism-python'),
      import('prismjs/components/prism-kotlin'),
      import('prismjs/components/prism-java'),
      import('prismjs/components/prism-bash'),
      import('prismjs/components/prism-sql'),
      import('prismjs/components/prism-yaml'),
      import('prismjs/components/prism-markdown'),
      import('prismjs/components/prism-rust'),
      import('prismjs/components/prism-go'),
      import('prismjs/components/prism-csharp'),
      import('prismjs/components/prism-dart'),
    ]);

    // Stage 3: languages extending c
    await Promise.allSettled([import('prismjs/components/prism-cpp')]);
  })();

  return loadPromise;
}

export { Prism };
