import {
  Input,
  BlobSource,
  ALL_FORMATS,
  Output,
  Mp4OutputFormat,
  BufferTarget,
  Conversion,
  MediaStreamVideoTrackSource,
  MediaStreamAudioTrackSource,
  NullTarget,
  EncodedPacket,
  EncodedAudioPacketSource,
  EncodedVideoPacketSource,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';

const bitrate = 3000000;
function mp4() {
  return new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
}

export async function trimVideo(file: Blob, end: number, duration: 10 | 30 = 30) {
  if (!Number.isFinite(end) || end < duration)
    throw new Error('Faltan segundos al inicio. Comprueba el tiempo final.');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('La grabación no contiene vídeo.');
    const first = await video.getFirstTimestamp();
    if ((await video.computeDuration()) < first + end - 0.08)
      throw new Error('La grabación termina antes de la marca.');
    const output = mp4();
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start: first + end - duration, end: first + end },
      video: { codec: 'avc', height: Math.min(720, await video.getDisplayHeight()), bitrate },
      audio: { codec: 'aac', bitrate: 128000 },
    });
    if (!conversion.isValid || conversion.discardedTracks.some((t) => t.track === video))
      throw new Error('No se puede generar H.264 con este archivo y dispositivo.');
    await conversion.execute();
    return new Blob([output.target.buffer!], { type: 'video/mp4' });
  } finally {
    input.dispose();
  }
}

// Keep encoded packets, never raw frames. Snapshots share immutable packets while waiting their turn.
export class CameraBuffer {
  private video: EncodedPacket[] = [];
  private audio: EncodedPacket[] = [];
  private vm?: EncodedVideoChunkMetadata;
  private am?: EncodedAudioChunkMetadata;
  private output?: Output;
  private stream?: MediaStream;
  private stopped = false;
  get preview() {
    return this.stream;
  }
  get bufferedSeconds() {
    const start = this.video.find((p) => p.type === 'key');
    return start ? Math.max(0, Math.floor(this.video.at(-1)!.timestamp - start.timestamp)) : 0;
  }
  private lastFrame = 0;
  private watchdog?: ReturnType<typeof setInterval>;
  private push(list: EncodedPacket[], p: EncodedPacket) {
    const prev = list.at(-1);
    if (prev && (p.timestamp - prev.timestamp > 1 || p.timestamp < prev.timestamp)) list.length = 0;
    list.push(p);
    while (list[0].timestamp < p.timestamp - 36) list.shift();
  }
  async start(interrupted: () => void) {
    if (!(await canEncodeVideo('avc', { width: 1280, height: 720, bitrate })))
      throw new Error('H.264 no disponible.');
    const audio = await canEncodeAudio('aac', {
      sampleRate: 48000,
      numberOfChannels: 1,
      bitrate: 128000,
    });
    const video = {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 25, max: 30 },
    };
    const stream = (this.stream = await navigator.mediaDevices
      .getUserMedia({ video, audio })
      .catch((e) => {
        if (!audio || this.stopped) throw e;
        return navigator.mediaDevices.getUserMedia({ video });
      }));
    return this.attach(stream, interrupted);
  }
  async attach(stream: MediaStream, interrupted: () => void) {
    this.stream = stream;
    if (this.stopped) {
      this.stop();
      throw new Error('Captura interrumpida.');
    }
    const fail = () => {
      if (!this.stopped) {
        this.stop();
        interrupted();
      }
    };
    for (const track of stream.getTracks()) {
      track.onended = fail;
      track.onmute = fail;
    }
    const output = (this.output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'fragmented' }),
      target: new NullTarget(),
    }));
    const v = new MediaStreamVideoTrackSource(
      stream.getVideoTracks()[0],
      {
        codec: 'avc',
        bitrate,
        keyFrameInterval: 1,
        latencyMode: 'realtime',
        onEncodedPacket: (p, m) => {
          if (m?.decoderConfig) this.vm = m;
          this.push(this.video, p);
          this.lastFrame = Date.now();
        },
      },
      { timestampBase: 'unix' },
    );
    output.addVideoTrack(v, { isRelativeToUnixEpoch: true });
    v.errorPromise.catch(fail);
    if (stream.getAudioTracks().length) {
      const a = new MediaStreamAudioTrackSource(
        stream.getAudioTracks()[0],
        {
          codec: 'aac',
          bitrate: 128000,
          onEncodedPacket: (p, m) => {
            if (m?.decoderConfig) this.am = m;
            this.push(this.audio, p);
          },
        },
        { timestampBase: 'unix' },
      );
      output.addAudioTrack(a, { isRelativeToUnixEpoch: true });
      a.errorPromise.catch(fail);
    }
    await output.start();
    this.lastFrame = Date.now();
    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastFrame > 5000) fail();
    }, 1000);
    return !!stream.getAudioTracks().length;
  }
  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.output?.cancel().catch(() => undefined);
    this.video = [];
    this.audio = [];
  }
  async snapshot(now: number, duration: 10 | 30 = 30) {
    const end = now / 1000;
    // Wait for encoder latency, but never substitute future frames for missing history.
    for (let i = 0; i < 20 && !this.stopped && (this.video.at(-1)?.timestamp ?? 0) < end; i++)
      await new Promise((r) => setTimeout(r, 75));
    const key = this.video.filter((p) => p.type === 'key' && p.timestamp <= end - duration).at(-1);
    if (!key || !this.vm || (this.video.at(-1)?.timestamp ?? 0) < end - 0.08)
      throw new Error('Faltan ' + duration + ' s continuos de vídeo.');
    const packets = this.video.filter(
      (p) => p.timestamp >= key.timestamp && p.timestamp <= end + 0.1,
    );
    const audio = this.audio.filter(
      (p) => p.timestamp >= key.timestamp && p.timestamp <= end + 0.1,
    );
    const vm = this.vm,
      am = this.am;
    return async () => {
      const output = mp4();
      const v = new EncodedVideoPacketSource('avc');
      output.addVideoTrack(v);
      const a = audio.length && am ? new EncodedAudioPacketSource('aac') : null;
      if (a) output.addAudioTrack(a);
      await output.start();
      const shift = (p: EncodedPacket) => p.clone({ timestamp: p.timestamp - key.timestamp });
      for (const [i, p] of packets.entries()) await v.add(shift(p), i ? undefined : vm);
      if (a) for (const [i, p] of audio.entries()) await a.add(shift(p), i ? undefined : am);
      await output.finalize();
      return trimVideo(
        new Blob([output.target.buffer!], { type: 'video/mp4' }),
        end - key.timestamp,
        duration,
      );
    };
  }
}
