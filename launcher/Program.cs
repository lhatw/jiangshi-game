using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;

namespace JiangshiLauncher
{
    internal static class Program
    {
        private const int DefaultPort = 8787;
        private const string AppResource = "app.zip";
        private const string NodeResource = "node.exe";
        private const string LicenseResource = "LICENSE.node.txt";

        private static int Main(string[] args)
        {
            try { Console.OutputEncoding = Encoding.UTF8; } catch { }
            try { Console.Title = "江市 · 开放世界 AI 文字游戏"; } catch { }

            try
            {
                return Run(args);
            }
            catch (Exception ex)
            {
                Console.WriteLine("启动失败：" + ex.Message);
                return Fail();
            }
        }

        private static int Run(string[] args)
        {
            bool noBrowser = string.Equals(Environment.GetEnvironmentVariable("JIANGSHI_NO_BROWSER"), "1", StringComparison.OrdinalIgnoreCase);
            foreach (string arg in args)
            {
                if (string.Equals(arg, "--no-browser", StringComparison.OrdinalIgnoreCase)) noBrowser = true;
            }

            int port = DefaultPort;
            int parsedPort;
            if (int.TryParse(Environment.GetEnvironmentVariable("JIANGSHI_PORT"), out parsedPort) && parsedPort > 0 && parsedPort < 65536)
            {
                port = parsedPort;
            }

            Console.WriteLine("江市 · 开放世界 AI 文字游戏");
            Console.WriteLine("正在准备启动环境...");

            string appRoot = ResolveAppRoot();
            Directory.CreateDirectory(appRoot);
            string appDir = Path.Combine(appRoot, "app");
            string nodePath = Path.Combine(appRoot, "node.exe");
            string dataDir = Environment.GetEnvironmentVariable("JIANGSHI_DATA_DIR");
            if (string.IsNullOrWhiteSpace(dataDir)) dataDir = Path.Combine(appRoot, "data");

            if (!EnsurePortFree(port)) return Fail();

            Console.WriteLine("正在释放游戏文件...");
            ExtractApp(appDir);
            ExtractResource(NodeResource, nodePath);
            ExtractResource(LicenseResource, Path.Combine(appRoot, "LICENSE.node.txt"));
            Directory.CreateDirectory(dataDir);

            var startInfo = new ProcessStartInfo
            {
                FileName = nodePath,
                Arguments = "server.js",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = false
            };
            startInfo.EnvironmentVariables["PORT"] = port.ToString();
            startInfo.EnvironmentVariables["HOST"] = "127.0.0.1";
            startInfo.EnvironmentVariables["JIANGSHI_DATA_DIR"] = dataDir;

            Console.WriteLine("正在启动游戏服务...");
            Process node = Process.Start(startInfo);
            if (node == null)
            {
                Console.WriteLine("错误：无法启动 Node 服务。");
                return Fail();
            }

            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                try { if (!node.HasExited) node.Kill(); } catch { }
            };

            if (!WaitForPort(node, port, 20000))
            {
                Console.WriteLine("错误：服务没有在预期时间内启动。");
                try { if (!node.HasExited) node.Kill(); } catch { }
                return Fail();
            }

            string url = "http://127.0.0.1:" + port + "/";
            Console.WriteLine("服务已启动：" + url);
            if (!noBrowser)
            {
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                    Console.WriteLine("已自动打开浏览器。");
                }
                catch (Exception ex)
                {
                    Console.WriteLine("无法自动打开浏览器：" + ex.Message);
                    Console.WriteLine("请手动打开：" + url);
                }
            }
            else
            {
                Console.WriteLine("已跳过自动打开浏览器（--no-browser）。");
            }

            Console.WriteLine("关闭此窗口或按 Ctrl+C 即可停止游戏服务。");
            node.WaitForExit();
            return node.ExitCode;
        }

        private static string ResolveAppRoot()
        {
            string configured = Environment.GetEnvironmentVariable("JIANGSHI_HOME");
            if (!string.IsNullOrWhiteSpace(configured)) return Path.GetFullPath(configured);

            string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JiangshiGame");
            try
            {
                Directory.CreateDirectory(local);
                return local;
            }
            catch (UnauthorizedAccessException)
            {
                Console.WriteLine("无法写入用户目录，改用程序目录保存运行文件。");
            }
            catch (IOException)
            {
                Console.WriteLine("无法写入用户目录，改用程序目录保存运行文件。");
            }

            string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            if (string.IsNullOrEmpty(exeDir)) exeDir = AppDomain.CurrentDomain.BaseDirectory;
            return Path.Combine(exeDir, "JiangshiGameData");
        }

        private static int Fail()
        {
            if (!string.Equals(Environment.GetEnvironmentVariable("JIANGSHI_NO_PAUSE"), "1", StringComparison.OrdinalIgnoreCase))
            {
                Console.WriteLine("按回车键退出...");
                try { Console.ReadLine(); } catch { }
            }
            return 1;
        }

        private static bool EnsurePortFree(int port)
        {
            List<int> pids = FindListeningPids(port);
            if (pids.Count > 0)
            {
                Console.WriteLine("端口 " + port + " 已被占用，正在结束占用进程...");
                foreach (int pid in pids)
                {
                    try
                    {
                        Process process = Process.GetProcessById(pid);
                        Console.WriteLine("结束进程 " + pid + " (" + process.ProcessName + ")");
                        process.Kill();
                        process.WaitForExit(3000);
                    }
                    catch (Exception ex)
                    {
                        Console.WriteLine("无法结束进程 " + pid + "：" + ex.Message);
                    }
                }
            }

            for (int i = 0; i < 50; i++)
            {
                if (IsPortFree(port)) return true;
                Thread.Sleep(100);
            }

            Console.WriteLine("错误：端口 " + port + " 仍被占用，无法启动。");
            return false;
        }

        private static bool IsPortFree(int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(IPAddress.Loopback, port);
                listener.Start();
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (listener != null)
                {
                    try { listener.Stop(); } catch { }
                }
            }
        }

        private static List<int> FindListeningPids(int port)
        {
            var pids = new List<int>();
            try
            {
                var startInfo = new ProcessStartInfo
                {
                    FileName = "netstat.exe",
                    Arguments = "-ano",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true
                };
                using (Process netstat = Process.Start(startInfo))
                {
                    if (netstat == null) return pids;
                    string output = netstat.StandardOutput.ReadToEnd();
                    netstat.WaitForExit(3000);
                    string suffix = ":" + port;
                    foreach (string rawLine in output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                    {
                        string line = rawLine.Trim();
                        if (!line.StartsWith("TCP", StringComparison.OrdinalIgnoreCase)) continue;
                        string[] parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        if (parts.Length < 5) continue;
                        if (!parts[1].EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) continue;
                        int pid;
                        if (!int.TryParse(parts[parts.Length - 1], out pid)) continue;
                        if (pid > 0 && !pids.Contains(pid)) pids.Add(pid);
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("读取端口占用信息失败：" + ex.Message);
            }
            return pids;
        }

        private static bool WaitForPort(Process node, int port, int timeoutMs)
        {
            Stopwatch stopwatch = Stopwatch.StartNew();
            while (stopwatch.ElapsedMilliseconds < timeoutMs)
            {
                if (node.HasExited)
                {
                    Console.WriteLine("Node 服务已退出，退出码：" + node.ExitCode);
                    return false;
                }
                try
                {
                    using (var client = new TcpClient())
                    {
                        IAsyncResult result = client.BeginConnect(IPAddress.Loopback, port, null, null);
                        if (result.AsyncWaitHandle.WaitOne(250) && client.Connected)
                        {
                            client.EndConnect(result);
                            return true;
                        }
                    }
                }
                catch { }
                Thread.Sleep(250);
            }
            return false;
        }

        private static void ExtractApp(string appDir)
        {
            if (Directory.Exists(appDir)) Directory.Delete(appDir, true);
            Directory.CreateDirectory(appDir);
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(AppResource))
            {
                if (stream == null) throw new InvalidOperationException("缺少嵌入的 app.zip。");
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string targetPath = Path.Combine(appDir, entry.FullName.Replace('/', Path.DirectorySeparatorChar));
                        if (entry.FullName.EndsWith("/", StringComparison.Ordinal))
                        {
                            Directory.CreateDirectory(targetPath);
                            continue;
                        }
                        string directory = Path.GetDirectoryName(targetPath);
                        if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
                        using (Stream entryStream = entry.Open())
                        using (FileStream output = File.Create(targetPath))
                        {
                            entryStream.CopyTo(output);
                        }
                    }
                }
            }
        }

        private static void ExtractResource(string resourceName, string targetPath)
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
            {
                if (stream == null) throw new InvalidOperationException("缺少嵌入资源：" + resourceName);
                string directory = Path.GetDirectoryName(targetPath);
                if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
                using (FileStream output = File.Create(targetPath))
                {
                    stream.CopyTo(output);
                }
            }
        }
    }
}
