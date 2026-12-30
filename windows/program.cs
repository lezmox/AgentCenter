// AgentCenter's helper on Windows, one small program for all that needs Windows itself. native.ts compiles these files
// once with the C# compiler that is part of Windows, which only knows C# 5. Paths come by the environment: nothing in a
// name can become part of a command.
using System;
using System.IO;
using System.Media;
using System.Text;
using System.Windows.Forms;

static class Program {
  [STAThread]
  static int Main(string[] args) {
    string what = args.Length > 0 ? args[0] : "";
    StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    output.AutoFlush = true;
    try {
      if (what == "popup") {
        Application.Run(new PopupWindow(output));
        return 0;
      }
      if (what == "view") {
        Viewer viewer = new Viewer(Environment.GetEnvironmentVariable("AGENT_CENTER_PICTURES").Split('\n'), int.Parse(args[1]));
        viewer.Shown += (s, e) => output.WriteLine("ok");
        Application.Run(viewer);
        return 0;
      }
      if (what == "pictures") {
        Pictures.Look(Environment.GetEnvironmentVariable("AGENT_CENTER_ROOT"), output);
        return 0;
      }
      if (what == "tone") {
        using (SoundPlayer player = new SoundPlayer(Environment.GetEnvironmentVariable("AGENT_CENTER_SOUND"))) player.PlaySync();
        return 0;
      }
    } catch (Exception error) {
      Console.Error.WriteLine(error.Message);
    }
    return 1;
  }
}
