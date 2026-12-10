export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number };
  parts?: GmailMessagePart[];
}

export interface PickedDriveFile {
  id: string;
  name: string;
  mimeType: string;
  url?: string;
  sizeBytes?: number;
}

/**
 * Decodes Gmail base64url-encoded body data into UTF-8 text.
 */
export function decodeBase64Url(input: string): string {
  if (!input) return '';
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/**
 * Encodes an RFC 2822 plain-text email into Gmail API base64url raw format.
 */
export function encodeMimeMessageBase64Url(to: string, subject: string, body: string): string {
  const cleanTo = to.replace(/[\r\n]+/g, '').trim();
  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  const mime = [
    `To: ${cleanTo}`,
    `Subject: ${cleanSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    body,
  ].join('\r\n');

  const bytes = new TextEncoder().encode(mime);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function extractEmailHeader(headers: GmailHeader[] | undefined, name: string): string {
  if (!headers) return '';
  const lower = name.toLowerCase();
  const match = headers.find((h) => h.name.toLowerCase() === lower);
  return match?.value ?? '';
}

/**
 * Extracts readable plain text from a Gmail message payload without rendering raw HTML.
 */
export function extractPlainTextBody(payload?: GmailMessagePart): string {
  if (!payload) return '';

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  if (payload.parts && payload.parts.length > 0) {
    // Prefer text/plain part recursively
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractPlainTextBody(part);
      if (nested) return nested;
    }
  }

  if (payload.body?.data) {
    const raw = decodeBase64Url(payload.body.data);
    if (payload.mimeType === 'text/html') {
      return raw
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
    }
    return raw;
  }

  return '';
}

export function getPickerOrigin(loc: { origin: string; ancestorOrigins?: ArrayLike<string> }): string {
  if (loc.ancestorOrigins && loc.ancestorOrigins.length > 0) {
    return loc.ancestorOrigins[loc.ancestorOrigins.length - 1];
  }
  return loc.origin;
}

declare global {
  interface Window {
    gapi?: {
      load: (api: string, callback: () => void) => void;
    };
    google?: {
      picker?: {
        ViewId: { DOCS: string };
        Action: { PICKED: string; CANCEL: string };
        PickerBuilder: new () => {
          addView: (view: string) => unknown;
          setOAuthToken: (token: string) => unknown;
          setCallback: (cb: (data: { action: string; docs?: PickedDriveFile[] }) => void) => unknown;
          setOrigin: (origin: string) => unknown;
          build: () => { setVisible: (visible: boolean) => void };
        };
      };
    };
  }
}

let pickerLoaderPromise: Promise<void> | null = null;

/**
 * Dynamically loads Google API script and initializes the Google Picker library.
 */
export function loadGooglePickerApi(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Picker is only available in browser environments.'));
  }
  if (window.google?.picker) {
    return Promise.resolve();
  }
  if (pickerLoaderPromise) {
    return pickerLoaderPromise;
  }

  pickerLoaderPromise = new Promise<void>((resolve, reject) => {
    const initPicker = () => {
      if (!window.gapi) {
        pickerLoaderPromise = null;
        reject(new Error('Google API loader unavailable.'));
        return;
      }
      window.gapi.load('picker', () => {
        if (window.google?.picker) {
          resolve();
        } else {
          pickerLoaderPromise = null;
          reject(new Error('Google Picker failed to initialize.'));
        }
      });
    };

    if (window.gapi) {
      initPicker();
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>('script[src="https://apis.google.com/js/api.js"]');
    if (existing) {
      existing.addEventListener('load', initPicker, { once: true });
      existing.addEventListener(
        'error',
        () => {
          pickerLoaderPromise = null;
          reject(new Error('Failed to load Google Picker script.'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.defer = true;
    script.onload = initPicker;
    script.onerror = () => {
      pickerLoaderPromise = null;
      reject(new Error('Failed to load Google Picker script. Check your network connection.'));
    };
    document.head.appendChild(script);
  });

  return pickerLoaderPromise;
}

/**
 * Opens the Google Picker widget using the client-side OAuth token (without a developer key).
 */
export async function openGoogleDrivePicker(
  accessToken: string,
  onPicked: (files: PickedDriveFile[]) => void,
): Promise<void> {
  await loadGooglePickerApi();
  const googlePicker = window.google?.picker;
  if (!googlePicker) {
    throw new Error('Google Picker widget is not available.');
  }

  const pickerOrigin = getPickerOrigin(window.location);
  const builder = new googlePicker.PickerBuilder();
  // Follow the exact Google Picker client pattern (no developer key)
  const configured = (
    (
      (
        builder.addView(googlePicker.ViewId.DOCS) as {
          setOAuthToken: (t: string) => unknown;
        }
      ).setOAuthToken(accessToken) as {
        setCallback: (cb: (data: { action: string; docs?: PickedDriveFile[] }) => void) => unknown;
      }
    ).setCallback((data) => {
      if (data.action === googlePicker.Action.PICKED && data.docs && data.docs.length > 0) {
        onPicked(data.docs);
      }
    }) as {
      setOrigin: (origin: string) => unknown;
    }
  ).setOrigin(pickerOrigin) as {
    build: () => { setVisible: (visible: boolean) => void };
  };

  const picker = configured.build();
  picker.setVisible(true);
}
