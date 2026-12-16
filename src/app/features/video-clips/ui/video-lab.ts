import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { cropCard, embedUrl, paintCard } from '../infrastructure/screen-test';
import { inspectVideo } from '../infrastructure/video-source.adapter';
import type { CameraBuffer } from '../infrastructure/mp4';

@Component({
  selector: 'app-video-lab',
  imports: [RouterLink],
  templateUrl: './video-lab.html',
  styleUrl: './video-lab.scss',
  host: { '(document:visibilitychange)': 'hidden()', '(window:pagehide)': 'cancel()' },
})
export class VideoLab {
  private sanitizer = inject(DomSanitizer);
  private card = viewChild.required<ElementRef<HTMLCanvasElement>>('card');
  readonly supported = !!navigator.mediaDevices?.getDisplayMedia;
  readonly embedded = signal<SafeResourceUrl | null>(null);
  readonly busy = signal(false);
  readonly message = signal('');
  readonly result = signal('');
  readonly info = signal('');
  readonly canShare = signal(false);
  private file?: File;
  private session = 0;
  private cleanup = () => {};
  private animation = 0;
  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancel();
      this.clear();
      cancelAnimationFrame(this.animation);
    });
  }
  ngAfterViewInit() {
    const ctx = this.card().nativeElement.getContext('2d')!;
    const draw = (now: number) => {
      if (!this.embedded()) paintCard(ctx, now / 1000);
      this.animation = requestAnimationFrame(draw);
    };
    this.animation = requestAnimationFrame(draw);
  }
  load(value: string) {
    if (this.busy()) return;
    const url = embedUrl(value);
    this.embedded.set(url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null);
    this.message.set(
      url
        ? 'Solo reproducción. Comprueba que ves el partido y oyes el audio.'
        : 'Introduce un enlace de YouTube o de www.tv.rfaf.es.',
    );
  }
  clear() {
    if (this.result()) URL.revokeObjectURL(this.result());
    this.result.set('');
    this.file = undefined;
    this.info.set('');
    this.canShare.set(false);
  }
  hidden() {
    if (document.hidden) this.cancel();
  }
  cancel(reason = 'Prueba cancelada.') {
    if (!this.busy()) return;
    this.session++;
    this.cleanup();
    this.busy.set(false);
    this.message.set(reason);
  }
  async test(screen: boolean) {
    if (this.busy() || this.embedded()) return;
    this.clear();
    this.busy.set(true);
    const id = ++this.session;
    const active = () => id === this.session;
    const input = document.createElement('video');
    input.muted = true;
    input.playsInline = true;
    let buffer: CameraBuffer | undefined,
      source: MediaStream | undefined,
      frames: MediaStream | undefined;
    let interval = 0;
    const stop = (this.cleanup = () => {
      window.clearInterval(interval);
      buffer?.stop();
      for (const stream of [source, frames]) stream?.getTracks().forEach((t) => t.stop());
      input.srcObject = null;
    });
    const lost = () => {
      if (active()) this.cancel('Se interrumpió la señal. Repite la prueba.');
    };
    try {
      if (!HTMLCanvasElement.prototype.captureStream || typeof VideoEncoder === 'undefined')
        throw Error('Este navegador no permite codificar la pista. Prueba en Safari con HTTPS.');
      this.message.set(
        screen
          ? 'Selecciona esta ventana y mantén la pista visible.'
          : 'Preparando vídeo de prueba…',
      );
      if (screen) {
        this.card().nativeElement.scrollIntoView({ block: 'center', behavior: 'instant' });
        source = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        if (!active()) {
          stop();
          return;
        }
        source.getVideoTracks()[0].onended = lost;
        input.srcObject = source;
        await input.play();
      }
      const { CameraBuffer } = await import('../infrastructure/mp4');
      if (!active()) return;
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const crop = screen ? cropCard(input, canvas) : null;
      const card = this.card().nativeElement;
      const ctx = canvas.getContext('2d')!;
      const started = Date.now();
      let last = started,
        found = false;
      const tick = () => {
        if (crop) {
          if (!crop()) {
            if (Date.now() - last > (found ? 600 : 5000))
              this.cancel(
                'No se detecta la pista completa. Comparte esta ventana y deja visibles ambas franjas.',
              );
            return;
          }
        } else ctx.drawImage(card, 0, 0);
        found = true;
        last = Date.now();
      };
      tick();
      interval = window.setInterval(tick, 40);
      while (active() && !found) await new Promise((resolve) => setTimeout(resolve, 100));
      if (!active()) return;
      frames = canvas.captureStream(25);
      const audio = source?.getAudioTracks()[0];
      if (audio) frames.addTrack(audio);
      buffer = new CameraBuffer();
      await buffer.attach(frames, lost);
      while (active() && buffer.bufferedSeconds < 10) {
        if (Date.now() - started > 22000)
          throw Error(
            'No llegaron diez segundos continuos. Comprueba la captura y el códec H.264.',
          );
        this.message.set('Grabando pista · ' + buffer.bufferedSeconds + ' / 10 s');
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!active()) return;
      const render = await buffer.snapshot(Date.now(), 10);
      if (!active()) return;
      stop();
      this.message.set('Verificando MP4…');
      const blob = await render();
      await inspectVideo(blob, 10);
      if (!active()) return;
      const { Input, BlobSource, ALL_FORMATS } = await import('mediabunny');
      if (!active()) return;
      const check = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      try {
        const track = await check.getPrimaryVideoTrack();
        if (!track || (await track.getCodec()) !== 'avc') throw Error('El resultado no es H.264.');
        const details =
          'H.264 · ' +
          (await check.computeDuration()).toFixed(2) +
          ' s · ' +
          ((await check.getPrimaryAudioTrack()) ? 'Con pista de audio' : 'Sin pista de audio');
        if (!active()) return;
        this.info.set(details);
      } finally {
        check.dispose();
      }
      this.file = new File([blob], 'Futsal-prueba-10s.mp4', { type: 'video/mp4' });
      this.result.set(URL.createObjectURL(this.file));
      this.canShare.set(!!navigator.share && !!navigator.canShare?.({ files: [this.file] }));
      this.message.set(
        screen
          ? 'Pantalla recortada. Comprueba el movimiento del balón.'
          : 'MP4 de prueba generado sin compartir pantalla.',
      );
    } catch (e) {
      if (active())
        this.message.set(
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'Permiso denegado o selección cancelada.'
            : e instanceof Error
              ? e.message
              : 'No se pudo completar la prueba.',
        );
    } finally {
      stop();
      if (active()) {
        this.busy.set(false);
        this.cleanup = () => {};
      }
    }
  }
  async share() {
    if (!this.file) return;
    try {
      await navigator.share({ files: [this.file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        this.message.set('Usa Descargar MP4 para guardar el archivo.');
    }
  }
}
