// Builds the MikroTik side. The router only ever connects outwards, and only obeys four fixed words:
// add, del, kick and unlock. Nothing sent by the web app is run as a script.
const SCRIPT = String.raw`:global HSack
:global HSfull
:if ([:typeof $HSack] != "str") do={ :set HSack "" }
:if ([:len [/system script job find script="hotspot-web"]] <= 1) do={
:local go true
:local n 0
:while ($go and ($n < 8)) do={
:set n ($n + 1)
:set go false
:local d [:tostr [/system clock get date]]
:local t [:tostr [/system clock get time]]
:local y [:tonum [:pick $d 0 4]]
:local mm ([:tonum ("1" . [:pick $d 5 7])] - 100)
:local da ([:tonum ("1" . [:pick $d 8 10])] - 100)
:if ($mm < 3) do={ :set y ($y - 1); :set mm ($mm + 12) }
:local dn ((365 * $y) + ($y / 4) - ($y / 100) + ($y / 400) + (((153 * ($mm - 3)) + 2) / 5) + $da)
:local now (($dn * 1440) + (([:tonum ("1" . [:pick $t 0 2])] - 100) * 60) + ([:tonum ("1" . [:pick $t 3 5])] - 100))
:local ip ""
:foreach i in=[/ip address find interface="ether1"] do={ :set ip [:tostr [/ip address get $i address]] }
:local b ("S|1|" . [/system identity get name] . "|" . $now . "|" . [:tostr [/system resource get uptime]] . "|" . [/system resource get cpu-load] . "|" . [/system resource get free-memory] . "|" . [/system resource get total-memory] . "|" . [/interface get ether1 rx-byte] . "|" . [/interface get ether1 tx-byte] . "|" . $ip . "|0\n")
:foreach a in=[/ip hotspot active find] do={
:do { :set b ($b . "A|" . [/ip hotspot active get $a user] . "|" . [:tostr [/ip hotspot active get $a address]] . "|" . [:tostr [/ip hotspot active get $a mac-address]] . "|" . [:tostr [/ip hotspot active get $a uptime]] . "|" . [/ip hotspot active get $a bytes-in] . "|" . [/ip hotspot active get $a bytes-out] . "\n") } on-error={}
}
:local full ($HSfull = true)
:foreach u in=[/ip hotspot user find dynamic=no] do={
:local nm [/ip hotspot user get $u name]
:local c [:tostr [/ip hotspot user get $u comment]]
:local p [:tostr [/ip hotspot user get $u profile]]
:if ([:pick $c 0 4] = "exp=") do={
:set b ($b . "U|" . $nm . "|" . $p . "|" . [:tostr [/ip hotspot user get $u mac-address]] . "|" . [:pick $c 4 [:find $c " "]] . "|0|" . [/ip hotspot user get $u bytes-in] . "|" . [/ip hotspot user get $u bytes-out] . "\n")
} else={
:if ($full and ([:typeof [:find $p "-day"]] = "num")) do={ :set b ($b . "N|" . $nm . "|" . $p . "\n") }
}
}
:if ($full) do={ :set b ($b . "F\n") }
:set b ($b . $HSack)
:do {
:local r [/tool fetch url="__URL__/api/router" http-method=post http-header-field="Authorization: Bearer __TOKEN__,Content-Type: text/plain" http-data=$b output=user as-value check-certificate=yes-without-crl]
:if (($r->"status") = "finished") do={
:set HSack ""
:set HSfull false
:local x ($r->"data")
:while ([:typeof [:find $x "\n"]] = "num") do={
:local q [:find $x "\n"]
:local l ([:pick $x 0 $q] . "|")
:set x [:pick $x ($q + 1) [:len $x]]
:if ($l = "FULL|") do={ :set HSfull true; :set go true }
:if ([:pick $l 0 2] = "C|") do={
:set l [:pick $l 2 [:len $l]]
:local f [:toarray ""]
:while ([:typeof [:find $l "|"]] = "num") do={
:local k [:find $l "|"]
:set f ($f , [:pick $l 0 $k])
:if (($k + 1) < [:len $l]) do={ :set l [:pick $l ($k + 1) [:len $l]] } else={ :set l "" }
}
:local id ($f->0)
:local v ($f->1)
:local c [:tostr ($f->2)]
:local p [:tostr ($f->3)]
:do {
:if ($v = "add") do={ :if ([:len [/ip hotspot user find name=$c]] = 0) do={ /ip hotspot user add name=$c password=$c profile=$p comment="voucher" } }
:if (($v = "kick") or ($v = "unlock") or ($v = "del")) do={
:if ($v = "unlock") do={ /ip hotspot user set [find name=$c] mac-address=00:00:00:00:00:00 }
:if ($v = "del") do={ /ip hotspot user remove [find name=$c] }
/ip hotspot cookie remove [find user=$c]
/ip hotspot active remove [find user=$c]
}
:set HSack ($HSack . "K|" . $id . "\n")
} on-error={ :set HSack ($HSack . "E|" . $id . "\n") }
:set go true
}
}
}
} on-error={ :log warning "HOTSPOT WEB: could not reach the web app" }
}
}
`;
const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\n/g, '\\n');
exports.rsc = (url, token) => {
  const src = SCRIPT.replace('__URL__', url).replace('__TOKEN__', token);
  const parts = []; for (let i = 0; i < src.length; i += 800) parts.push(src.slice(i, i + 800));
  return `# Connects this hotspot to ${url}\n/system scheduler remove [find name="hotspot-web"]\n/system script remove [find name="hotspot-web"]\n:global HSsrc ""\n` +
    parts.map(p => `:set HSsrc ($HSsrc . "${esc(p)}")\n`).join('') +
    `:global HSfull true\n:if ([:len $HSsrc] != ${src.length}) do={ :error "The script did not arrive complete" }\n` +
    `/system script add name=hotspot-web policy=read,write,policy,test source=$HSsrc\n/system scheduler add name=hotspot-web interval=30s start-time=startup on-event=hotspot-web policy=read,write,policy,test\n:set HSsrc\n/system script run hotspot-web\n:put "DONE: connected to the web app"\n`;
};
exports.SCRIPT = SCRIPT;
