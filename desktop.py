"""Private child service for the packaged GoodJobs UI. Source users run main.py."""
import json
import os
import secrets
import socket
import sys
import threading


def main():
    os.environ['GOODJOBS_DESKTOP'] = '1'
    from app_paths import USER_ROOT
    USER_ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chdir(USER_ROOT)

    from fastapi import Request, Response
    import uvicorn
    from main import app

    # Only this application's parent process receives the random address and ticket.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        host = '127.0.0.1:' + str(sock.getsockname()[1])
        ticket = secrets.token_hex(32)
        app.state.embedded_host = host

        @app.middleware('http')
        async def private_console(request: Request, call_next):
            provided = request.headers.get('x-goodjobs-session', '')
            if (request.headers.get('host') != host or not provided.isascii()
                    or not secrets.compare_digest(provided, ticket)):
                return Response(status_code=403)
            return await call_next(request)

        class DesktopServer(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets)
                if self.started:
                    print('GOODJOBS_READY ' + json.dumps({'origin': 'http://' + host, 'ticket': ticket}), flush=True)

        server = DesktopServer(uvicorn.Config(
            app, loop='asyncio', http='h11', ws='none', access_log=False, log_config=None,
            timeout_graceful_shutdown=4, proxy_headers=False,
        ))

        def stop():
            server.should_exit = True

        def watch_parent():
            # EOF also occurs when the parent process crashes.
            os.read(sys.stdin.fileno(), 1)
            stop()

        app.state.quit_desktop = stop
        threading.Thread(target=watch_parent, daemon=True).start()
        server.run(sockets=[sock])


if __name__ == '__main__':
    main()
