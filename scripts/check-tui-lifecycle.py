"""Exercise only the offline demo in a real PTY and verify terminal restoration."""
import fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time

# Keep a session leader alive while measuring restoration: Darwin invalidates a
# controlling terminal's termios ioctls once that session leader has exited.
if '--child' in sys.argv:
    before = termios.tcgetattr(0)
    result = subprocess.run(['./dot', '--demo', '--no-rex-panel'])
    after = termios.tcgetattr(0)
    restored = (before[3] & (termios.ICANON | termios.ECHO)) == (after[3] & (termios.ICANON | termios.ECHO))
    print('PTY_RESTORED=' + json.dumps(restored), flush=True)
    sys.exit(result.returncode)

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
original = termios.tcgetattr(slave)
def controlling_terminal():
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
child = subprocess.Popen([sys.executable, __file__, '--child'], stdin=slave, stdout=slave, stderr=slave,
                         env={**os.environ, 'TERM': 'xterm-256color'}, preexec_fn=controlling_terminal)
output = bytearray()
try:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and b'Message Dot' not in output:
        if select.select([master], [], [], 0.1)[0]: output.extend(os.read(master, 65536))
    if b'Message Dot' not in output: raise RuntimeError('Offline composer did not become ready')
    # The first painted frame can precede the useInput effect. Wait for raw input readiness.
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and termios.tcgetattr(slave)[3] & termios.ICANON:
        time.sleep(0.05)
    time.sleep(0.15)
    os.write(master, b'\x03')
    deadline = time.monotonic() + 10
    while child.poll() is None and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]: output.extend(os.read(master, 65536))
    child.wait(timeout=1)
    drain_deadline = time.monotonic() + 2
    while time.monotonic() < drain_deadline and select.select([master], [], [], 0.1)[0]:
        chunk = os.read(master, 65536)
        if not chunk: break
        output.extend(chunk)
    result = {'exitCode': child.returncode, 'alternateEntered': b'\x1b[?1049h' in output,
              'alternateRestored': b'\x1b[?1049l' in output,
              'mouseRestored': b'\x1b[?1000l' in output and b'\x1b[?1006l' in output,
              'canonicalAndEchoRestored': b'PTY_RESTORED=true' in output}
    print(json.dumps(result))
    if result['exitCode'] != 0 or not all(value for key, value in result.items() if key != 'exitCode'):
        raise RuntimeError('Terminal lifecycle check failed')
finally:
    if child.poll() is None:
        os.killpg(child.pid, signal.SIGKILL); child.wait(timeout=5)
    os.close(master); os.close(slave)
