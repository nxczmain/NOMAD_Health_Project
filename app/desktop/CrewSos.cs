using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

internal sealed class CrewSos : IDisposable
{
    internal const string Channel = "nomad-sos";
    internal const int Port = 47563;
    private static readonly TimeSpan Retention = TimeSpan.FromHours(1);
    private static readonly int[] RetryTimes = { 0, 700, 1800, 3500, 6000 };
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 2048, RecursionLimit = 6 };
    private readonly Timer timer = new Timer { Interval = 150 };
    private readonly Dictionary<string, Delivery> outgoing = new Dictionary<string, Delivery>();
    private readonly Dictionary<string, Packet> incoming = new Dictionary<string, Packet>();
    private readonly List<Transmission> transmissions = new List<Transmission>();
    private UdpClient socket;
    private IPEndPoint[] targets = new IPEndPoint[0];
    private byte[] encryptionKey, authenticationKey;
    private string member, name, location, stage;
    private CoreWebView2 view;

    private sealed class Request
    {
        public string operation { get; set; }
        public string id { get; set; }
        public string key { get; set; }
        public string name { get; set; }
        public string location { get; set; }
        public string stage { get; set; }
    }

    private sealed class Packet
    {
        public string Kind { get; set; }
        public string Id { get; set; }
        public string Sender { get; set; }
        public string Target { get; set; }
        public string Name { get; set; }
        public string Location { get; set; }
        public string Stage { get; set; }
        public long Time { get; set; }
    }

    private sealed class Delivery
    {
        public DateTime Started { get; set; }
        public bool Complete { get; set; }
        public readonly Dictionary<string, string> Received = new Dictionary<string, string>();
        public readonly Dictionary<string, string> Responding = new Dictionary<string, string>();
    }

    private sealed class Transmission
    {
        public Packet Packet { get; set; }
        public DateTime Started { get; set; }
        public int Attempt { get; set; }
    }

    internal CrewSos()
    {
        timer.Tick += (sender, args) => ProcessNetwork();
    }

    internal void Handle(CoreWebView2 browser, string message)
    {
        if (message.Length > 1200) return;
        view = browser;
        Request request;
        try { request = json.Deserialize<Request>(message); }
        catch (ArgumentException) { return; }
        catch (InvalidOperationException) { return; }
        if (request == null) return;
        if (request.operation == "leave") { Leave(); return; }
        if (request.operation == "join")
        {
            Join(request);
            return;
        }
        if (request.operation == "identity" && socket != null && ValidText(request.name, 80, true) &&
            ValidText(request.location, 100, false) && ValidText(request.stage, 42, true))
        {
            name = request.name.Trim();
            location = request.location.Trim();
            stage = request.stage.Trim();
            return;
        }
        if (!IsGuid(request.id)) return;
        if (request.operation == "send") SendAlert(request.id);
        if (request.operation == "respond")
        {
            Packet alert;
            if (incoming.TryGetValue(request.id, out alert))
                Schedule(CreatePacket("responding", alert.Id, alert.Sender));
        }
    }

    private void Join(Request request)
    {
        Leave();
        if (!Regex.IsMatch(request.key ?? "", @"\A[a-fA-F0-9]{32}\z") || !ValidText(request.name, 80, true) ||
            !ValidText(request.location ?? "", 100, false) || !ValidText(request.stage, 42, true))
        {
            Publish(new { channel = Channel, type = "connection", id = request.id, ready = false, message = "Enter a valid mission code and crew details." });
            return;
        }
        try
        {
            var key = new byte[16];
            for (int i = 0; i < key.Length; i++)
                key[i] = Byte.Parse(request.key.Substring(i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            using (var derive = new HMACSHA256(key))
            {
                encryptionKey = derive.ComputeHash(Encoding.UTF8.GetBytes("NOMAD SOS v1 encryption"));
                authenticationKey = derive.ComputeHash(Encoding.UTF8.GetBytes("NOMAD SOS v1 authentication"));
            }
            Array.Clear(key, 0, key.Length);
            targets = NetworkInterface.GetAllNetworkInterfaces().Where(nic => nic.OperationalStatus == OperationalStatus.Up &&
                    nic.NetworkInterfaceType != NetworkInterfaceType.Loopback && nic.NetworkInterfaceType != NetworkInterfaceType.Tunnel)
                .SelectMany(nic => nic.GetIPProperties().UnicastAddresses)
                .Where(item => item.Address.AddressFamily == AddressFamily.InterNetwork && item.IPv4Mask != null)
                .Select(item =>
                {
                    byte[] ip = item.Address.GetAddressBytes(), mask = item.IPv4Mask.GetAddressBytes();
                    return new IPAddress(ip.Select((value, index) => (byte)(value | ~mask[index])).ToArray());
                }).Distinct().Select(address => new IPEndPoint(address, Port)).ToArray();
            if (targets.Length == 0) throw new InvalidOperationException("Connect this terminal to the mission network.");
            socket = new UdpClient(AddressFamily.InterNetwork);
            socket.Client.ExclusiveAddressUse = false;
            socket.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            socket.Client.Bind(new IPEndPoint(IPAddress.Any, Port));
            socket.EnableBroadcast = true;
            member = Guid.NewGuid().ToString("N");
            name = request.name.Trim();
            location = (request.location ?? "").Trim();
            stage = request.stage.Trim();
            timer.Start();
            Publish(new { channel = Channel, type = "connection", id = request.id, ready = true });
        }
        catch (Exception exception)
        {
            string message = exception is InvalidOperationException ? exception.Message : "The SOS channel could not open. Check the network and firewall.";
            Leave();
            Publish(new { channel = Channel, type = "connection", id = request.id, ready = false, message });
        }
    }

    private void SendAlert(string id)
    {
        if (socket == null)
        {
            Publish(new { channel = Channel, type = "delivery", id, status = "not-delivered" });
            return;
        }
        if (outgoing.ContainsKey(id)) return;
        if (outgoing.Count >= 64) outgoing.Remove(outgoing.OrderBy(item => item.Value.Started).First().Key);
        outgoing.Add(id, new Delivery { Started = DateTime.UtcNow });
        Schedule(CreatePacket("sos", id, ""));
    }

    private Packet CreatePacket(string kind, string id, string target)
    {
        return new Packet { Kind = kind, Id = id, Sender = member, Target = target, Name = name,
            Location = kind == "sos" ? location : "", Stage = kind == "sos" ? stage : "", Time = DateTime.UtcNow.Ticks };
    }

    private void Schedule(Packet packet)
    {
        if (socket == null || transmissions.Count >= 128) return;
        var transmission = new Transmission { Packet = packet, Started = DateTime.UtcNow, Attempt = 1 };
        transmissions.Add(transmission);
        Broadcast(packet);
    }

    private void ProcessNetwork()
    {
        if (socket == null) return;
        try
        {
            for (int i = 0; i < 24 && socket.Available > 0; i++)
            {
                var remote = new IPEndPoint(IPAddress.Any, 0);
                byte[] data = socket.Receive(ref remote);
                var packet = Decode(data);
                if (packet != null) Receive(packet);
            }
        }
        catch (SocketException) { /* The next poll can recover from a temporary network error. */ }

        DateTime now = DateTime.UtcNow;
        for (int i = transmissions.Count - 1; i >= 0; i--)
        {
            var item = transmissions[i];
            if ((now - item.Started).TotalMilliseconds < RetryTimes[item.Attempt]) continue;
            Broadcast(item.Packet);
            if (++item.Attempt == RetryTimes.Length) transmissions.RemoveAt(i);
        }
        foreach (var entry in outgoing.ToArray())
        {
            var delivery = entry.Value;
            if (now - delivery.Started > Retention) { outgoing.Remove(entry.Key); continue; }
            if (!delivery.Complete && now - delivery.Started >= TimeSpan.FromSeconds(8))
            {
                delivery.Complete = true;
                if (delivery.Received.Count == 0) PublishDelivery(entry.Key, delivery, "not-delivered");
            }
        }
        foreach (var entry in incoming.ToArray())
            if (entry.Value.Time < now.Subtract(Retention).Ticks) incoming.Remove(entry.Key);
    }

    private void Receive(Packet packet)
    {
        if (packet.Sender == member || !IsGuid(packet.Id) || !IsGuid(packet.Sender) || !ValidText(packet.Name, 80, true)) return;
        var now = DateTime.UtcNow;
        if (packet.Time > now.AddSeconds(40).Ticks || packet.Time < now.AddSeconds(-40).Ticks) return;
        if (packet.Kind == "sos")
        {
            if (!ValidText(packet.Stage, 42, true) || !ValidText(packet.Location, 100, false)) return;
            Packet previous;
            if (!incoming.TryGetValue(packet.Id, out previous))
            {
                if (incoming.Count >= 128) return;
                if (!Publish(new { channel = Channel, type = "incoming", id = packet.Id, name = packet.Name,
                    location = packet.Location, stage = packet.Stage, at = new DateTime(packet.Time, DateTimeKind.Utc).ToString("o") })) return;
                incoming.Add(packet.Id, packet);
            }
            else if (previous.Sender != packet.Sender) return;
            Broadcast(CreatePacket("delivered", packet.Id, packet.Sender));
            return;
        }
        Delivery delivery;
        if (packet.Target != member || !outgoing.TryGetValue(packet.Id, out delivery) ||
            (packet.Kind != "delivered" && packet.Kind != "responding")) return;
        bool newReceiver = !delivery.Received.ContainsKey(packet.Sender);
        delivery.Received[packet.Sender] = packet.Name;
        bool newResponder = packet.Kind == "responding" && !delivery.Responding.ContainsKey(packet.Sender);
        if (newResponder) delivery.Responding[packet.Sender] = packet.Name;
        if (newReceiver || newResponder)
            PublishDelivery(packet.Id, delivery, delivery.Responding.Count > 0 ? "responding" : "delivered");
    }

    private void PublishDelivery(string id, Delivery delivery, string status)
    {
        Publish(new { channel = Channel, type = "delivery", id, status, delivered = delivery.Received.Count,
            responders = delivery.Responding.Values.ToArray() });
    }

    private void Broadcast(Packet packet)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(packet));
        byte[] data;
        using (var aes = Aes.Create())
        {
            aes.Key = encryptionKey;
            aes.GenerateIV();
            using (var transform = aes.CreateEncryptor()) data = aes.IV.Concat(transform.TransformFinalBlock(bytes, 0, bytes.Length)).ToArray();
        }
        using (var hmac = new HMACSHA256(authenticationKey)) data = data.Concat(hmac.ComputeHash(data)).ToArray();
        foreach (var target in targets)
            try { socket.Send(data, data.Length, target); }
            catch (SocketException) { /* The scheduled retries and delivery state handle unavailable peers. */ }
    }

    private Packet Decode(byte[] data)
    {
        if (data.Length < 64 || data.Length > 1400 || data.Length % 16 != 0) return null;
        int payload = data.Length - 32;
        byte[] expected;
        using (var hmac = new HMACSHA256(authenticationKey)) expected = hmac.ComputeHash(data, 0, payload);
        int difference = 0;
        for (int i = 0; i < expected.Length; i++) difference |= expected[i] ^ data[payload + i];
        if (difference != 0) return null;
        try
        {
            using (var aes = Aes.Create())
            {
                aes.Key = encryptionKey;
                aes.IV = data.Take(16).ToArray();
                using (var transform = aes.CreateDecryptor())
                    return json.Deserialize<Packet>(Encoding.UTF8.GetString(transform.TransformFinalBlock(data, 16, payload - 16)));
            }
        }
        catch (CryptographicException) { return null; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool IsGuid(string value)
    {
        Guid unused;
        return Guid.TryParseExact(value, "N", out unused);
    }

    private static bool ValidText(string value, int limit, bool required)
    {
        return value != null && value.Length <= limit && (!required || !String.IsNullOrWhiteSpace(value)) && !value.Any(Char.IsControl);
    }

    private bool Publish(object data)
    {
        if (view == null) return false;
        try { view.PostWebMessageAsJson(json.Serialize(data)); return true; }
        catch (InvalidOperationException) { return false; }
    }

    private void Leave()
    {
        timer.Stop();
        if (socket != null) socket.Close();
        socket = null;
        if (encryptionKey != null) Array.Clear(encryptionKey, 0, encryptionKey.Length);
        if (authenticationKey != null) Array.Clear(authenticationKey, 0, authenticationKey.Length);
        encryptionKey = authenticationKey = null;
        outgoing.Clear();
        incoming.Clear();
        transmissions.Clear();
    }

    public void Dispose()
    {
        Leave();
        timer.Dispose();
    }
}
