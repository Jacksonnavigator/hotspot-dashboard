// Builds the MikroTik side. The router only ever connects outwards, and only obeys five fixed words:
// add, del, kick, unlock and ext (set the end time). Nothing sent by the web app is run as a script.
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
:local b ("S|3|" . [/system identity get name] . "|" . $now . "|" . [:tostr [/system resource get uptime]] . "|" . [/system resource get cpu-load] . "|" . [/system resource get free-memory] . "|" . [/system resource get total-memory] . "|" . [/interface get ether1 rx-byte] . "|" . [/interface get ether1 tx-byte] . "|" . $ip . "|" . [:len [/ip firewall address-list find list="hotspot-guess"]] . "\n")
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
:if ($v = "ext") do={
:local w (" | renewed")
:if ([:len [/ip hotspot user find name=$c]] = 0) do={
/ip hotspot user add name=$c password=$c profile=$p comment=("exp=" . ($f->4) . $w)
:if ([:len [:tostr ($f->5)]] = 17) do={ /ip hotspot user set [find name=$c] mac-address=[:tostr ($f->5)] }
} else={
:local o [:tostr [/ip hotspot user get [find name=$c] comment]]
:local h [:find $o " "]
:if (([:pick $o 0 4] = "exp=") and ([:typeof $h] = "num")) do={ :set w [:pick $o $h [:len $o]] }
/ip hotspot user set [find name=$c] comment=("exp=" . ($f->4) . $w)
}
}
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
// Reads the router's own log. A phone that enters 10 wrong codes within 10 minutes is cut off for 10 minutes.
const GUARD = String.raw`:global HGseen
:global HGn
:global HGr
:if ([:typeof $HGr] != "num") do={ :set HGr 0; :set HGn [:toarray ""] }
:set HGr ($HGr + 1)
:if ($HGr > 40) do={ :set HGr 1; :set HGn [:toarray ""] }
:local ids [/log find message~"login failed: invalid"]
:local n [:len $ids]
:local last ""
:if ($n > 0) do={ :set last [:tostr [:pick $ids ($n - 1)]] }
:if ([:typeof $HGseen] = "str") do={
:local i $n
:local go true
:while ($go and ($i > 0)) do={
:set i ($i - 1)
:local e [:pick $ids $i]
:if ([:tostr $e] = $HGseen) do={ :set go false } else={
:local m ""
:do { :set m [:tostr [/log get $e message]] } on-error={}
:local z ([:len $m] - 1)
:while (($z > 0) and ([:pick $m $z ($z + 1)] != ")")) do={ :set z ($z - 1) }
:local a $z
:while (($a > 0) and ([:pick $m $a ($a + 1)] != "(")) do={ :set a ($a - 1) }
:local ip [:pick $m ($a + 1) $z]
:if (($z > 0) and ([:pick $ip 0 8] = "10.5.50.")) do={
:local c ($HGn->$ip)
:if ([:typeof $c] != "num") do={ :set c 0 }
:set c ($c + 1)
:set ($HGn->$ip) $c
:if ($c = 10) do={
:do { /ip firewall address-list add list=hotspot-guess address=$ip timeout=10m } on-error={}
:log warning ("HOTSPOT GUARD: too many wrong codes, stopped for 10 minutes: " . $ip)
}
}
}
}
}
:set HGseen $last
`;
// Keeps the last 10 days of records on the router itself, one file per day.
const BACKUP = String.raw`:local d [:tostr [/system clock get date]]
:do { /tool fetch url="__URL__/api/backup.json" http-header-field="Authorization: Bearer __TOKEN__" check-certificate=yes-without-crl dst-path=("hotspot-backup-" . [:pick $d 9 10] . ".json") } on-error={ :log warning "HOTSPOT BACKUP: could not fetch the backup" }
`;
const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\n/g, '\\n');
exports.rsc = (url, token) => {
  const add = (name, code, every) => {
    const src = code.replace('__URL__', url).replace('__TOKEN__', token), parts = []; for (let i = 0; i < src.length; i += 800) parts.push(src.slice(i, i + 800));
    return `/system scheduler remove [find name="${name}"]\n/system script remove [find name="${name}"]\n:set HSsrc ""\n` + parts.map(p => `:set HSsrc ($HSsrc . "${esc(p)}")\n`).join('') +
      `:if ([:len $HSsrc] != ${src.length}) do={ :error "The script did not arrive complete" }\n/system script add name=${name} policy=read,write,policy,test source=$HSsrc\n/system scheduler add name=${name} interval=${every} start-time=startup on-event=${name} policy=read,write,policy,test\n`;
  };
  return `# Connects this hotspot to ${url}\n:global HSsrc ""\n:global HSfull true\n` + add('hotspot-web', SCRIPT, '30s') + add('hotspot-backup', BACKUP, '6h') + add('hotspot-guard', GUARD, '15s') +
    `/ip firewall raw remove [find comment="hotspot: wrong codes"]\n/ip firewall raw add chain=prerouting in-interface=bridge-hotspot src-address-list=hotspot-guess protocol=tcp action=drop comment="hotspot: wrong codes"\n:set HSsrc\n` +
    `/system script run hotspot-web\n/system script run hotspot-backup\n:put "DONE: connected to the web app"\n`;
};
exports.SCRIPT = SCRIPT;
