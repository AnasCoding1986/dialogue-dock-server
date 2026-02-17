const dns = require('dns');
try {
    dns.setServers(['1.1.1.1']);
    console.log("Using 1.1.1.1");
} catch (e) { console.error("Could not set DNS", e); }

console.log("Resolving google.com");
dns.resolve4('google.com', (err) => {
    if (err) console.log("google.com failed");
    else console.log("google.com success");
});

const shard = 'cluster0-shard-00-00.zdajqzn.mongodb.net';
console.log(`Resolving ${shard}`);
dns.resolve4(shard, (err, addresses) => {
    if (err) console.log(`${shard} FAILED: ${err.code}`);
    else console.log(`${shard} RESOLVED: ${addresses}`);
});
