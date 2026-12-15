import { build } from 'esbuild';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run with CHROME_PATH set on systems without Chrome in the default Windows location.
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {CameraBuffer,trimVideo} from './src/app/features/video-clips/infrastructure/mp4';
import {inspectVideo} from './src/app/features/video-clips/infrastructure/video-source.adapter';
import {Input,BlobSource,ALL_FORMATS} from 'mediabunny';
(async()=>{
 const camera=new CameraBuffer();
 try{
 const audio=await camera.start(()=>{console.error('Interrupted')});
 if(await camera.snapshot(Date.now()).then(()=>true,()=>false))throw Error('Insufficient footage');
 await new Promise(r=>setTimeout(r,38000));
 const snapshot=await camera.snapshot(Date.now());
 await new Promise(r=>setTimeout(r,1250));
 const overlap=await camera.snapshot(Date.now());
 if(camera.bufferedSeconds>36)throw Error('Unbounded buffer');
 camera.stop();
 const blob=await snapshot();
 for(const video of [blob,await overlap(),await trimVideo(blob,30)]){
 await inspectVideo(video);
 const input=new Input({source:new BlobSource(video),formats:ALL_FORMATS});
 const codec=await input.getMimeType(),duration=await input.computeDuration();
 if(!codec.includes('avc')||audio&&!codec.includes('mp4a'))throw Error(codec);
 const track=await input.getPrimaryVideoTrack();
 await fetch('/log',{method:'POST',body:JSON.stringify({codec,duration,size:video.size,width:await track.getDisplayWidth(),height:await track.getDisplayHeight()})});
 input.dispose();
 }
 await fetch('/result',{method:'POST',body:'OK'});
 }catch(e){camera.stop();await fetch('/result',{method:'POST',body:String(e)+' '+e.stack})}
})();
`,
  },
  write: false,
  bundle: true,
});
const profile = await mkdtemp(join(tmpdir(), 'futsal-video-'));
const server = createServer(async (req, res) => {
  if (req.method === 'POST') {
    let message = '';
    for await (const data of req) message += data;
    console.log(message);
    res.end();
    if (req.url === '/result') finish(message === 'OK' ? 0 : 1);
  } else if (req.url === '/test.js') res.end(bundle.outputFiles[0].contents);
  else res.end('<body><script src="/test.js"></script>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const chrome = spawn(
  process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  [
    '--headless=new',
    '--no-first-run',
    '--disable-background-networking',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port,
  ],
  { windowsHide: true, stdio: 'ignore' },
);
const timeout = setTimeout(() => finish(1), 100000);
function finish(code) {
  clearTimeout(timeout);
  process.exitCode = code;
  server.close();
  chrome.kill();
}
chrome.on('exit', async () => {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
});
