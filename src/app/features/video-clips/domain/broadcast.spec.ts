import { parseBroadcast, broadcastLink, playerUrl } from './broadcast';
describe('Enlaces de retransmisión', () => {
  it('admite YouTube en directo y RFAF TV y descarta parámetros de seguimiento', () => {
    const yt = parseBroadcast('https://www.youtube.com/live/abcdefghijk?feature=share')!;
    expect(playerUrl(yt)).toContain(
      'youtube-nocookie.com/embed/abcdefghijk?playsinline=1&enablejsapi=1',
    );
    expect(broadcastLink(parseBroadcast('https://youtu.be/abcdefghijk')!)).toBe(
      'https://www.youtube.com/watch?v=abcdefghijk',
    );
    expect(playerUrl(parseBroadcast('https://www.tv.rfaf.es/videos/12848-rfaftv-6?x=3')!)).toBe(
      'https://www.tv.rfaf.es/videos/detail/12848-rfaftv-6',
    );
  });
  it('rechaza dominios ajenos y metadatos manipulados', () => {
    for (const url of [
      'https://youtube.com.evil.example/live/abcdefghijk',
      'javascript:alert(1)',
      'https://www.tv.rfaf.es/login',
      'http://youtu.be/abcdefghijk',
    ])
      expect(parseBroadcast(url)).toBeNull();
    expect(broadcastLink({ sourceType: 'rfaf', sourceVideoId: '../../other' })).toBe('');
  });
});
