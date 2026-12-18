using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Jellyfin.Plugin.BackdropPicker.Configuration;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

public sealed class PickerImage
{
    [JsonPropertyName("url")] public string Url { get; set; } = string.Empty;
    [JsonPropertyName("rank")] public int Rank { get; set; }
    [JsonPropertyName("width")] public int? Width { get; set; }
    [JsonPropertyName("height")] public int? Height { get; set; }
    [JsonPropertyName("provider")] public string? Provider { get; set; }
}

public sealed class PickerImages
{
    [JsonPropertyName("source")] public string? Source { get; set; }
    [JsonPropertyName("images")] public List<PickerImage> Images { get; set; } = new();
}

/// <summary>Talks to the picker backend's /plugin/* endpoints. Never throws: errors give null.</summary>
public sealed class PickerClient : IDisposable
{
    private readonly HttpClient _http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private readonly ILogger<PickerClient> _logger;

    public PickerClient(ILogger<PickerClient> logger) => _logger = logger;

    private static PluginConfiguration? Config => Plugin.Instance?.Configuration;

    public static bool IsConfigured => Config is { } c && !string.IsNullOrWhiteSpace(c.BackendUrl) && !string.IsNullOrWhiteSpace(c.ApiKey);

    public HttpClient Http => _http;

    internal HttpRequestMessage Request(HttpMethod method, string path)
    {
        var c = Config!;
        var req = new HttpRequestMessage(method, c.BackendUrl.TrimEnd('/') + path);
        req.Headers.Add("X-Picker-Key", c.ApiKey);
        return req;
    }

    private CancellationTokenSource Timed(CancellationToken ct, int? seconds = null)
    {
        var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(Math.Max(1, seconds ?? Config?.TimeoutSeconds ?? 10)));
        return cts;
    }

    /// <summary>The picker's images for an item, or null when the backend can't be reached.</summary>
    public async Task<PickerImages?> GetImagesAsync(Guid itemId, string type, int? count, CancellationToken ct)
    {
        if (!IsConfigured)
        {
            return null;
        }

        var path = type == "Backdrop"
            ? $"/plugin/backdrops/{itemId:N}" + (count is { } n ? $"?count={n}" : string.Empty)
            : $"/plugin/images/{itemId:N}?type={type}";
        try
        {
            using var cts = Timed(ct);
            using var req = Request(HttpMethod.Get, path);
            using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                _logger.LogWarning("Backdrop picker: {Path} answered {Status}", path, (int)res.StatusCode);
                return null;
            }

            return await res.Content.ReadFromJsonAsync<PickerImages>(cts.Token).ConfigureAwait(false);
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            _logger.LogWarning("Backdrop picker: {Path} failed: {Message}", path, e.Message);
            return null;
        }
    }

    /// <summary>Ask the backend to check backdrop 0 of an item (it answers 202 and works in the background).</summary>
    public async Task CheckAsync(Guid itemId, CancellationToken ct)
    {
        if (!IsConfigured)
        {
            return;
        }

        try
        {
            using var cts = Timed(ct);
            using var req = Request(HttpMethod.Post, $"/plugin/check/{itemId:N}");
            using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                _logger.LogWarning("Backdrop picker: check {Id} answered {Status}", itemId, (int)res.StatusCode);
            }
        }
        catch (Exception e)
        {
            _logger.LogWarning("Backdrop picker: check {Id} failed: {Message}", itemId, e.Message);
        }
    }

    /// <summary>
    /// Tell the backend that an item is new so it picks backdrops now (it answers at once and works in the
    /// background). Returns the backend's status ("started", "noid", "has-choice", ...) or null on error.
    /// </summary>
    public async Task<string?> NewItemAsync(Guid itemId, CancellationToken ct)
    {
        if (!IsConfigured)
        {
            return null;
        }

        try
        {
            using var cts = Timed(ct, 30);
            using var req = Request(HttpMethod.Post, $"/plugin/new/{itemId:N}");
            using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                _logger.LogWarning("Backdrop picker: new item {Id} answered {Status}", itemId, (int)res.StatusCode);
                return null;
            }

            var body = await res.Content.ReadFromJsonAsync<JsonElement>(cts.Token).ConfigureAwait(false);
            return body.TryGetProperty("status", out var st) ? st.GetString() : null;
        }
        catch (Exception e)
        {
            _logger.LogWarning("Backdrop picker: new item {Id} failed: {Message}", itemId, e.Message);
            return null;
        }
    }

    /// <summary>Backend health as raw JSON, or an error object.</summary>
    public async Task<JsonElement> HealthAsync(CancellationToken ct)
    {
        if (!IsConfigured)
        {
            return JsonSerializer.SerializeToElement(new { ok = false, error = "not configured" });
        }

        try
        {
            using var cts = Timed(ct, 5);
            using var req = Request(HttpMethod.Get, "/plugin/health");
            using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                return JsonSerializer.SerializeToElement(new { ok = false, error = $"HTTP {(int)res.StatusCode}" });
            }

            return await res.Content.ReadFromJsonAsync<JsonElement>(cts.Token).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            return JsonSerializer.SerializeToElement(new { ok = false, error = e.Message });
        }
    }

    /// <summary>POST/GET on the backend's own /api (used by the nightly task).</summary>
    public async Task<JsonElement?> ApiAsync(HttpMethod method, string path, CancellationToken ct)
    {
        using var cts = Timed(ct, 30);
        using var req = Request(method, path);
        using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadFromJsonAsync<JsonElement>(cts.Token).ConfigureAwait(false);
    }

    public void Dispose() => _http.Dispose();
}
