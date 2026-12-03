// The bot's own face (its mascot or picture, as the app draws it) as a small PNG, for the islands outside the page:
// the PC island's window and the phone's island. ChatGroup's lesson: the island shows who is working with that bot's
// own face, never a generic mascot.

const FACE_PX = 96;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("face image failed"));
    image.src = src;
  });
}

function asDataUrl(href: string): Promise<string> {
  return fetch(href).then((response) => response.blob()).then((blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("face picture failed"));
    reader.readAsDataURL(blob);
  }));
}

/** The mascot's eyes and mouth are drawn by its frame clock once it is on screen: wait for them (at most a moment). */
async function drawn(svg: SVGSVGElement): Promise<void> {
  for (const until = Date.now() + 1_500; Date.now() < until; await new Promise((resolve) => setTimeout(resolve, 50))) {
    if (!svg.querySelector("path:not([d])")) return;
  }
}

/** A PNG data URL of the avatar drawn inside `host` (an svg mascot or an img picture), or null. */
export async function faceFromElement(host: Element | null, size = FACE_PX): Promise<string | null> {
  if (!host || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const draw = canvas.getContext("2d");
  if (!draw) return null;
  const svg = host.querySelector("svg");
  const picture = host.querySelector("img");
  try {
    if (svg) {
      await drawn(svg);
      const copy = svg.cloneNode(true) as SVGSVGElement;
      // An svg drawn as a picture loads nothing itself: the mascot's own picture goes inside it.
      for (const image of Array.from(copy.querySelectorAll("image"))) {
        const href = image.getAttribute("href") ?? image.getAttribute("xlink:href");
        if (href && !href.startsWith("data:")) image.setAttribute("href", await asDataUrl(new URL(href, location.href).href));
      }
      copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      copy.setAttribute("width", String(size));
      copy.setAttribute("height", String(size));
      const text = new XMLSerializer().serializeToString(copy);
      draw.drawImage(await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`), 0, 0, size, size);
    } else if (picture?.src) {
      const image = await loadImage(picture.currentSrc || picture.src);
      const side = Math.min(image.naturalWidth, image.naturalHeight) || 1;
      draw.beginPath();
      draw.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      draw.clip();
      draw.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    } else return null;
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
