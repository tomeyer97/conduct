# Local server for the trainers: like `python3 -m http.server`, but tells the browser never to cache,
# so every reload gets the latest code, routes, advice and voice manifest.
#
# draw: POST /tts {"text": "..."} -> {"file": "<hash>.mp3"}: the examiner's voice for a line that has no recording yet (street names of a
# drawn scenario). Same voice / model / settings / file-name hash as tools/voice-lines.mjs; the mp3 is saved in voice/ and the manifests are
# updated, so a line is only ever generated once. The ElevenLabs key is read here, at request time, from ~/.config/elevenlabs/api_key: it is
# never sent to the browser, printed or logged. Off when that file is missing or with `--no-tts`. Local requests only (127.0.0.1, same origin).
import http.server, socketserver, sys, os, json, hashlib, threading, urllib.request, urllib.error
ROOT = os.getcwd()
VOICE, MODEL = 'onwK4e9ZLuTAKqWW03F9', 'eleven_multilingual_v2'
KEY_FILE = os.path.expanduser('~/.config/elevenlabs/api_key')
args = [a for a in sys.argv[1:] if not a.startswith('--')]
port = int(args[0]) if args else 8765
TTS = '--no-tts' not in sys.argv and os.path.isfile(KEY_FILE)
tts_lock = threading.Lock()

def tts(text):
    vdir = os.path.join(ROOT, 'voice'); os.makedirs(vdir, exist_ok=True)
    name = hashlib.sha1((VOICE + '|' + MODEL + '|' + text).encode('utf-8')).hexdigest()[:16] + '.mp3'
    path, man_path = os.path.join(vdir, name), os.path.join(vdir, 'manifest.json')
    with tts_lock:
        try:
            with open(man_path, encoding='utf-8') as f: man = json.load(f)
        except Exception: man = {}
        cached = os.path.isfile(path)
        if not cached:
            shout = text.rstrip().endswith('!') or '!!' in text or '?!' in text
            body = json.dumps({'text': text, 'model_id': MODEL, 'voice_settings': {'stability': 0.3 if shout else 0.55, 'similarity_boost': 0.8,
                               'style': 0.55 if shout else 0.15, 'use_speaker_boost': True}}).encode('utf-8')
            with open(KEY_FILE, encoding='utf-8') as f: key = f.read().strip()
            req = urllib.request.Request('https://api.elevenlabs.io/v1/text-to-speech/%s?output_format=mp3_44100_96' % VOICE, data=body, method='POST',
                                         headers={'xi-api-key': key, 'Content-Type': 'application/json'})
            del key
            with urllib.request.urlopen(req, timeout=40) as res: audio = res.read()
            with open(path + '.tmp', 'wb') as f: f.write(audio)
            os.replace(path + '.tmp', path)
        if man.get(text) != name:
            man[text] = name
            with open(man_path + '.tmp', 'w', encoding='utf-8') as f: json.dump(man, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(man_path + '.tmp', man_path)
            js = os.path.join(vdir, 'manifest.js')
            with open(js + '.tmp', 'w', encoding='utf-8') as f: f.write('window.VOICE_MANIFEST = ' + json.dumps(man, ensure_ascii=False, separators=(',', ':')) + ';\n')
            os.replace(js + '.tmp', js)
    return name, cached

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Expires', '0')
        if TTS: self.send_header('X-Tts', '1')   # draw: the page asks for recordings only when this server can make them
        super().end_headers()
    def log_message(self, *a): pass
    def reply(self, code, obj):
        data = json.dumps(obj).encode('utf-8')
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_POST(self):
        try:
            if self.path != '/tts' or not TTS: return self.reply(404, {'error': 'not found'})
            own = ('http://127.0.0.1:%d' % port, 'http://localhost:%d' % port)
            origin = self.headers.get('Origin')
            if (origin and origin not in own) or self.headers.get('Host') not in [o[7:] for o in own]: return self.reply(403, {'error': 'local page only'})
            if (self.headers.get('Content-Type') or '').split(';')[0].strip() != 'application/json': return self.reply(415, {'error': 'json only'})
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0 or n > 4000: return self.reply(400, {'error': 'bad length'})
            text = json.loads(self.rfile.read(n).decode('utf-8')).get('text')
            if not isinstance(text, str) or not text.strip() or len(text) > 300 or any(ord(c) < 32 for c in text): return self.reply(400, {'error': 'bad text'})
            try: name, cached = tts(text.strip())
            except urllib.error.HTTPError as e: return self.reply(502, {'error': 'voice service answered %d' % e.code})   # never the body or the request: no key in any message
            except Exception: return self.reply(502, {'error': 'voice service not reachable'})
            self.reply(200, {'file': name, 'cached': cached})
        except Exception:
            try: self.reply(400, {'error': 'bad request'})
            except Exception: pass

if __name__ == '__main__':
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('127.0.0.1', port), NoCache) as s: s.serve_forever()
