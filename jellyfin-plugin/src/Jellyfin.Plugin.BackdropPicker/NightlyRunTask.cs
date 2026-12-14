using System.Text.Json;
using MediaBrowser.Model.Tasks;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Starts the backend's nightly run (new titles, seasons without a backdrop) and follows it, so it
/// shows under Scheduled Tasks with schedule, last run and errors. The work itself runs in the backend.
/// </summary>
public class NightlyRunTask : IScheduledTask
{
    private static readonly TimeSpan MaxRun = TimeSpan.FromHours(2);
    private readonly PickerClient _client;
    private readonly ILogger<NightlyRunTask> _logger;

    public NightlyRunTask(PickerClient client, ILogger<NightlyRunTask> logger)
    {
        _client = client;
        _logger = logger;
    }

    public string Name => "Backdrop picker: nightly run";

    public string Key => "BackdropPickerNightlyRun";

    public string Description => "Picks backdrops for new titles and fills seasons that lack one, in the backdrop picker backend.";

    public string Category => "Backdrop Picker";

    public IEnumerable<TaskTriggerInfo> GetDefaultTriggers()
    {
        yield return new TaskTriggerInfo { Type = TaskTriggerInfoType.DailyTrigger, TimeOfDayTicks = TimeSpan.FromHours(3).Ticks };
    }

    public async Task ExecuteAsync(IProgress<double> progress, CancellationToken cancellationToken)
    {
        if (!PickerClient.IsConfigured)
        {
            throw new InvalidOperationException("Backdrop picker: set the backend URL and key first.");
        }

        await _client.ApiAsync(HttpMethod.Post, "/api/run", cancellationToken).ConfigureAwait(false);
        var started = DateTime.UtcNow;
        while (DateTime.UtcNow - started < MaxRun)
        {
            await Task.Delay(TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false);
            JsonElement? s;
            try
            {
                s = await _client.ApiAsync(HttpMethod.Get, "/api/status", cancellationToken).ConfigureAwait(false);
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                _logger.LogWarning("Backdrop picker: status failed: {Message}", e.Message);
                continue;
            }

            if (s is not { } st)
            {
                continue;
            }

            var done = st.TryGetProperty("done", out var d) && d.TryGetInt32(out var dv) ? dv : 0;
            var total = st.TryGetProperty("total", out var t) && t.TryGetInt32(out var tv) ? tv : 0;
            if (total > 0)
            {
                progress.Report(Math.Min(100, done * 100.0 / total));
            }

            if (!(st.TryGetProperty("running", out var r) && r.ValueKind == JsonValueKind.True))
            {
                foreach (var line in st.TryGetProperty("log", out var log) && log.ValueKind == JsonValueKind.Array ? log.EnumerateArray().TakeLast(20) : Enumerable.Empty<JsonElement>())
                {
                    _logger.LogInformation("Backdrop picker: {Line}", line.GetString());
                }

                progress.Report(100);
                return;
            }
        }

        _logger.LogWarning("Backdrop picker: nightly run still busy after {Hours} h; no longer followed", MaxRun.TotalHours);
    }
}
