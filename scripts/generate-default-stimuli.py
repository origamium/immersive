"""Run after `swift build --package-path native -c release` (requires ffmpeg).
Uses AcousticCore's actual ESS generator; verifies decoded ALAC samples.
"""
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
out = root / 'public/stimuli'
out.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as temp:
    mono = Path(temp) / 'reference.wav'
    subprocess.run([str(root / 'native/.build/release/acoustic-lab'), 'generate', str(mono)], check=True)
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(mono), '-f', 'f32le', '-'])
    reference = struct.unpack(f'<{len(raw)//4}f', raw)
    assert len(reference) == 727680  # 15.16 seconds, including both markers
    assets = []
    for channel, speaker in enumerate(['FL', 'FR']):
        filename = f'ess-48k-{speaker.lower()}-v1.m4a'
        dest = out / filename
        pan = 'stereo|c0=c0|c1=0*c0' if channel == 0 else 'stereo|c0=0*c0|c1=c0'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(mono), '-af', f'pan={pan}',
                        '-c:a', 'alac', '-sample_fmt', 's32p', '-ar', '48000', '-movflags', '+faststart', str(dest)], check=True)
        decoded = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(dest), '-f', 'f32le', '-'])
        samples = struct.unpack(f'<{len(decoded)//4}f', decoded)
        assert len(samples) == len(reference)*2
        assert max(abs(x) for x in samples[1-channel::2]) == 0
        error = max(abs(a-b) for a,b in zip(reference, samples[channel::2]))
        assert error <= 2**-23, error  # 24-bit quantization only
        assert max(abs(x) for x in samples) <= 10**(-30/20)+2**-23
        assets.append({'speakerId': speaker, 'filename': filename,
                       'sha256': hashlib.sha256(dest.read_bytes()).hexdigest(), 'bytes': dest.stat().st_size})
    manifest = {'version': 1, 'sampleRate': 48000, 'bitDepth': 24, 'amplitudeDBFS': -30,
                'sweepSeconds': 10, 'startHz': 20, 'endHz': 20000, 'durationSeconds': 15.16,
                'firstMarkerSeconds': 1, 'sweepStartSeconds': 1.58, 'lastMarkerSeconds': 14.58,
                'referenceSpeaker': None, 'assets': assets}
    (root / 'src/acoustics/default-stimuli.json').write_text(json.dumps(manifest, indent=2)+'\n')
    print('Verified: 24-bit stereo ALAC, native ESS match, silent opposite channel, level and duration.')
