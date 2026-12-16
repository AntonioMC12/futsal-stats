import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { VideoLab } from './video-lab';

describe('Prueba de vídeo', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    const f = TestBed.createComponent(VideoLab);
    f.detectChanges();
    return f;
  }
  it('separa la reproducción de las pruebas locales', async () => {
    const f = setup();
    const lab = f.componentInstance;
    lab.load('https://www.tv.rfaf.es/videos/detail/12848-rfaftv-6');
    f.detectChanges();
    expect(f.nativeElement.querySelector('iframe').src).toContain('12848-rfaftv-6');
    expect(f.nativeElement.querySelector('.primary').disabled).toBe(true);
    await lab.test(true);
    expect(lab.busy()).toBe(false);
    lab.load('https://youtu.be/abcdefghijk');
    f.detectChanges();
    expect(f.nativeElement.querySelector('iframe').src).toContain('youtube-nocookie.com/embed/');
  });
  it('libera las pistas si se cancela antes de conceder permiso', async () => {
    const original = HTMLCanvasElement.prototype;
    const stop = vi.fn();
    const f = setup();
    const lab = f.componentInstance;
    const card = f.nativeElement.querySelector('canvas');
    card.scrollIntoView = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(original, 'captureStream');
    Object.defineProperty(original, 'captureStream', { configurable: true, value: vi.fn() });
    try {
      vi.stubGlobal('VideoEncoder', class {});
      vi.stubGlobal('navigator', {
        mediaDevices: { getDisplayMedia: async () => ({ getTracks: () => [{ stop }] }) },
      });
      const running = lab.test(true);
      lab.cancel();
      await running;
      expect(stop).toHaveBeenCalled();
      expect(lab.result()).toBe('');
      expect(lab.busy()).toBe(false);
    } finally {
      if (previous) Object.defineProperty(original, 'captureStream', previous);
      else Reflect.deleteProperty(original, 'captureStream');
    }
  });
});
