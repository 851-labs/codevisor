# A made-up cloud for trials

Only for a trial on one machine: it signs everybody in as the same invented person, and passes on what an app and a second server say to each other. Nothing here is meant to be merged as it is.

1. `bun install` and a build of `packages/api`, which `./b server` makes anyway.
2. The cloud, on 127.0.0.1:45879. It ends by itself after two hours: `node packages/blood/scripts/made-up-cloud/cloud.mjs`
3. The second server, with a made-up agent: `./b server --fake-agent --dev-cloud-port 45879`. It prints its address. Let it join the cloud as "Workshop":
   `curl -X POST -H 'content-type: application/json' -d '{"serverUrl":"http://127.0.0.1:45879","sessionToken":"made-up-token","machineName":"Workshop"}' http://127.0.0.1:PORT/v1/cloud/connect`
4. The app: `build/client --dev-cloud-port 45879 --instance-id trial --client-data build/trial/data --cache build/trial/cache --server-data DATA`, where DATA is the data folder of another server on this machine, which is then "this computer". It signs in by itself. Workshop comes into the list, and everything of it goes over the relay.
5. A page for the trial, on port 45874 of the same machine: `node packages/blood/scripts/made-up-cloud/live-site.mjs`. Open `localhost:45874` in a browser tab of a chat on Workshop. It holds a WebSocket beside a download of 100 MB and shows how long answers take.

`GET http://127.0.0.1:45879/cut?s=5` cuts the line of every machine and keeps it away for five seconds.
