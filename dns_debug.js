const dns = require('dns');
try {
    dns.setServers(['8.8.8.8']);
    console.log("Using 8.8.8.8");
} catch (e) { console.error("Could not set DNS", e); }

console.log("Resolving SRV for _mongodb._tcp.cluster0.zdajqzn.mongodb.net");
dns.resolveSrv('_mongodb._tcp.cluster0.zdajqzn.mongodb.net', (err, addresses) => {
    if (err) {
        console.error("SRV Lookup Failed:", err);
    } else {
        console.log("SRV Records:", JSON.stringify(addresses, null, 2));
    }
});
