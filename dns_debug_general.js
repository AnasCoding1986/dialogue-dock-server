const dns = require('dns');
try {
    dns.setServers(['8.8.8.8']);
    console.log("Using 8.8.8.8");
} catch (e) { console.error("Could not set DNS", e); }

console.log("Resolving google.com");
dns.resolve4('google.com', (err, addresses) => {
    if (err) {
        console.error("Lookup Failed:", err);
    } else {
        console.log("Records:", JSON.stringify(addresses, null, 2));
    }
});
