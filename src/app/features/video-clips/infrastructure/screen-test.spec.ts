import { embedUrl, locateCard } from './screen-test';

describe('Laboratorio de vídeo', () => {
  it('permite solo los reproductores previstos y elimina parámetros ajenos', () => {
    expect(embedUrl('https://www.tv.rfaf.es/videos/detail/12848-rfaftv-6?x=3')).toBe(
      'https://www.tv.rfaf.es/videos/detail/12848-rfaftv-6',
    );
    expect(embedUrl('https://youtu.be/abcdefghijk')).toBe(
      'https://www.youtube-nocookie.com/embed/abcdefghijk?playsinline=1',
    );
    for (const url of [
      'https://www.tv.rfaf.es.ejemplo.com/videos/123-x',
      'javascript:alert(1)',
      'https://www.tv.rfaf.es/',
      'https://youtube.com/watch?v=short',
    ])
      expect(embedUrl(url)).toBe('');
  });
  it('descarta imágenes sin la pista completa y localiza el área 16:9', () => {
    const data = new Uint8ClampedArray(220 * 120 * 4);
    const frame = { data, width: 220, height: 120 } as ImageData;
    expect(locateCard(frame)).toBeNull();
    for (let x = 15; x < 175; x++) data.set([255, 0, 255, 255], (220 * 10 + x) * 4);
    expect(locateCard(frame)).toBeNull();
    for (let x = 15; x < 175; x++) data.set([0, 255, 255, 255], (220 * 99 + x) * 4);
    expect(locateCard(frame)).toEqual({ x: 17, y: 12, w: 156, h: 86 });
  });
});
