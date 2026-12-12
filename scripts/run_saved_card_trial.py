"""Start the synthetic Shopping Agent trial from two trusted Git checkouts on macOS/Linux."""
import argparse
import os
from pathlib import Path
import secrets
import selectors
import signal
import socket
import subprocess
import sys
import tempfile
import threading

UI = Path(__file__).resolve().parents[1]
HOST = '127.0.0.1'


def export_head(repo, destination, *files):
    destination.mkdir()
    ref = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repo, text=True).strip()
    print(repo.name, ref, flush=True)
    archive = subprocess.check_output(['git', 'archive', ref, *files], cwd=repo)
    subprocess.run(['tar', '-xf', '-'], cwd=destination, check=True, input=archive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', type=Path, required=True)
    parser.add_argument('--port', type=int, default=40162)
    parser.add_argument('--fixture-port', type=int, default=41766)
    args = parser.parse_args()
    ports = {args.port, args.fixture_port}
    if len(ports) != 2 or not all(1024 <= port <= 65535 for port in ports):
        parser.error('Choose two different unprivileged ports.')
    for port in ports:
        with socket.socket() as sock:
            sock.bind((HOST, port))
    entry = 'node_modules/next/dist/bin/next'
    if not (UI / entry).is_file():
        parser.error('Install the UI dependencies from the lockfile first.')
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    with tempfile.TemporaryDirectory(prefix='saved-card-') as tmp:
        ui, backend = Path(tmp) / 'ui', Path(tmp) / 'backend'
        export_head(args.backend, backend, 'scripts/saved_card_trial.py',
                    'services/payment_orchestration/saved_card_review.py')
        export_head(UI, ui)
        if any(ui.glob('.env*')):
            parser.error('Refusing dotenv configuration in the trial copy.')
        (ui / 'node_modules').symlink_to((UI / 'node_modules').resolve(), target_is_directory=True)
        # The regular storefront imports two remote fonts. Use only the bundled fonts here.
        css = ui / 'src/app/globals.css'
        css.write_text(''.join(line for line in css.read_text().splitlines(keepends=True)
                               if not line.startswith("@import url('https://fonts.googleapis.com/")))
        common = dict(PATH=os.environ['PATH'], HOME=tmp, PSA_SAVED_CARD_TRIAL='1',
                      PSA_TRIAL_SECRET=secrets.token_hex(32), PSA_TRIAL_PORT=str(args.fixture_port))
        children = []
        try:
            fixture = subprocess.Popen([sys.executable, '-S', '-m', 'scripts.saved_card_trial'],
                                       cwd=backend, start_new_session=True, stdout=subprocess.PIPE,
                                       env=dict(common, PIVOTA_ENV='test'))
            children.append(fixture)
            with selectors.DefaultSelector() as selector:
                selector.register(fixture.stdout, selectors.EVENT_READ)
                if not selector.select(10) or fixture.stdout.readline() != b'READY\n':
                    raise SystemExit('The local fixture did not start.')
            if stop.is_set():
                return
            env = dict(common, NEXT_TELEMETRY_DISABLED='1', CI='1', PSA_TRIAL_ENABLED='1',
                       NEXT_PUBLIC_AGENPAZ_TRIAL='1', PSA_TRIAL_UI_PORT=str(args.port))
            children.append(subprocess.Popen(['node', entry, 'dev', '-H', HOST, '-p', str(args.port)],
                                               cwd=ui, start_new_session=True, env=env))
            print(f'Once ready, open http://{HOST}:{args.port}/ in a private session. '
                  'Synthetic US orders only. Ctrl+C stops both servers.', flush=True)
            while not stop.wait(0.3):
                if any(p.poll() is not None for p in children):
                    raise SystemExit('A trial process exited.')
        finally:
            for child in reversed(children):
                if child.poll() is None:
                    try:
                        os.killpg(child.pid, signal.SIGTERM)
                        child.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
                    except ProcessLookupError:
                        pass


if __name__ == '__main__':
    main()
