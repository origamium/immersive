"""Run after `swift build --package-path native -c release` (requires ffmpeg and macOS afconvert).
Uses AcousticCore's actual ESS generator; verifies decoded ALAC samples.
"""
import array
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
out = root / 'public/stimuli'
out.mkdir(parents=True, exist_ok=True)
# ffmpeg channel order, and the layout afconvert stores in the file. ffmpeg's own ALAC has no layout,
# so a player could not tell which channel is LFE.
CHANNELS = {'stereo': (['FL', 'FR'], 'Stereo'), '5.1': (['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'], 'MPEG_5_1_D')}
# A subwoofer cannot reproduce the 2-8 kHz markers, so FL plays them and LFE carries only the sweep.
# The AVR low-passes LFE (at most 250 Hz on the AVC-A110), so that sweep stops at 400 Hz.
ASSETS = [
    {'speakerId': 'FL', 'layout': 'stereo', 'mediaProfile': 'stereo', 'referenceSpeaker': None, 'startHz': 20, 'endHz': 20000},
    {'speakerId': 'FR', 'layout': 'stereo', 'mediaProfile': 'stereo', 'referenceSpeaker': None, 'startHz': 20, 'endHz': 20000},
    {'speakerId': 'LFE', 'layout': '5.1', 'mediaProfile': 'multiCh', 'referenceSpeaker': 'FL', 'startHz': 15, 'endHz': 400},
]


def decode(path):
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'f32le', '-'])
    return array.array('f', raw)


assets = []
with tempfile.TemporaryDirectory() as temp:
    for spec in ASSETS:
        speaker, layout = spec['speakerId'], spec.pop('layout')
        mono = Path(temp) / f'{speaker}.wav'
        subprocess.run([str(root / 'native/.build/release/acoustic-lab'), 'generate', str(mono),
                        str(spec['startHz']), str(spec['endHz'])], check=True)
        reference = decode(mono)
        assert len(reference) == 727680  # 15.16 seconds, including both markers
        # The sweep and its padding sit between the two markers.
        start, end = round(1.5 * 48000), round(14.5 * 48000)
        sweep = array.array('f', bytes(4 * start)) + reference[start:end] + array.array('f', bytes(4 * (len(reference) - end)))
        markers = array.array('f', (a - b for a, b in zip(reference, sweep)))
        expected = {speaker: sweep}
        marker_speaker = spec['referenceSpeaker'] or speaker
        expected[marker_speaker] = reference if marker_speaker == speaker else markers

        filename = f'ess-48k-{speaker.lower()}-v1.m4a'
        dest = out / filename
        names, stored = CHANNELS[layout]

        def verify(samples):
            assert len(samples) == len(reference) * len(names)
            for i, name in enumerate(names):
                channel = samples[i::len(names)]
                if name in expected:
                    error = max(abs(a - b) for a, b in zip(expected[name], channel))
                    assert error <= 2**-23, (speaker, name, error)  # 24-bit quantization only
                else:
                    assert max(map(abs, channel)) == 0, (speaker, name)
            assert max(map(abs, samples)) <= 10**(-30 / 20) + 2**-23

        # An existing file is only checked: encoding the same audio again would still change its hash.
        if not dest.exists():
            pcm = Path(temp) / f'{speaker}-channels.wav'
            pan = '|'.join(f'c{i}=' + ('c0' if name == marker_speaker else '0*c0') + ('+c1' if name == speaker else '')
                           for i, name in enumerate(names))
            source = array.array('f', (x for pair in zip(markers, sweep) for x in pair))
            subprocess.run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', '-',
                            '-af', f'pan={layout}|{pan}', '-c:a', 'pcm_s24le', str(pcm)], input=source.tobytes(), check=True)
            subprocess.run(['afconvert', '-f', 'm4af', '-d', 'alac', '-l', stored, str(pcm), str(dest)], check=True)
        verify(decode(dest))
        assets.append({**spec, 'filename': filename,
                       'sha256': hashlib.sha256(dest.read_bytes()).hexdigest(), 'bytes': dest.stat().st_size})
manifest = {'version': 2, 'sampleRate': 48000, 'bitDepth': 24, 'amplitudeDBFS': -30,
            'sweepSeconds': 10, 'durationSeconds': 15.16,
            'firstMarkerSeconds': 1, 'sweepStartSeconds': 1.58, 'lastMarkerSeconds': 14.58,
            'assets': assets}
(root / 'src/acoustics/default-stimuli.json').write_text(json.dumps(manifest, indent=2) + '\n')
print('Verified: 24-bit ALAC, native ESS match, silence in every other channel, level and duration.')
