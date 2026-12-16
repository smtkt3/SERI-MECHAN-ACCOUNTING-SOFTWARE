#requires -Version 5.1
# Run on the installing Windows account. Keep the credential out of terminal output.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$title = 'Seri Mechan - Super Admin'
$path = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriber CLI\operator.dpapi'
try {
  $secret = (Get-Content -LiteralPath $path -Raw).Trim() | ConvertTo-SecureString
  if (!$secret.Length) {throw 'Empty credential'}
} catch {
  [void][System.Windows.MessageBox]::Show('The live password could not be opened. Use the Windows account that installed Super Admin on this computer.', $title, 'OK', 'Warning')
  return
}
[xml]$layout = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        Title="Seri Mechan - Super Admin" Width="536" SizeToContent="Height"
        WindowStartupLocation="CenterScreen" ResizeMode="CanMinimize"
        ShowInTaskbar="True" ShowActivated="True" Topmost="True"
        Background="White" Foreground="#142F4D" FontFamily="Segoe UI" FontSize="14">
  <StackPanel Margin="24">
    <TextBlock Text="Super Admin" FontSize="22" FontWeight="SemiBold"/>
    <TextBlock Text="Live Supabase   /   http://127.0.0.1:4867" Margin="0,4,0,20"/>
    <TextBlock Text="Username" Foreground="#526680"/>
    <TextBlock Text="super-admin" FontWeight="SemiBold" Margin="0,3,0,14"/>
    <TextBlock Text="Password" Foreground="#526680"/>
    <Grid Margin="0,5,0,10">
      <PasswordBox Name="Masked" Padding="8" IsHitTestVisible="False" Focusable="False"/>
      <TextBox Name="VisibleText" Padding="8" IsReadOnly="True" Visibility="Collapsed"
               HorizontalScrollBarVisibility="Auto" FontFamily="Consolas"/>
    </Grid>
    <CheckBox Name="Reveal" Content="Show password"/>
    <TextBlock Name="Status" Margin="0,15,0,15" TextWrapping="Wrap" Foreground="#526680"
               Text="Copy the password and paste it into Super Admin."/>
    <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
      <Button Name="Copy" Padding="16,7" Margin="0,0,10,0" Content="Copy password"
              Background="#164ED4" Foreground="White" BorderThickness="0"/>
      <Button IsCancel="True" Padding="16,7" Content="Close"/>
    </StackPanel>
  </StackPanel>
</Window>
'@
try {
  $window = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($layout))
  $masked = $window.FindName('Masked')
  $visibleText = $window.FindName('VisibleText')
  $reveal = $window.FindName('Reveal')
  $status = $window.FindName('Status')
  $masked.Password = '************'
  $reveal.Add_Checked({
    $visibleText.Text = [Net.NetworkCredential]::new('', $secret).Password
    $masked.Visibility = 'Collapsed'
    $visibleText.Visibility = 'Visible'
  })
  $reveal.Add_Unchecked({
    $visibleText.Clear()
    $visibleText.Visibility = 'Collapsed'
    $masked.Visibility = 'Visible'
  })
  $window.Add_Deactivated({
    $reveal.IsChecked = $false
    $window.Topmost = $false
  })
  $window.FindName('Copy').Add_Click({
    try {
      [Windows.Clipboard]::SetText([Net.NetworkCredential]::new('', $secret).Password)
      $reveal.IsChecked = $false
      $window.Topmost = $false
      $status.Text = 'Copied. Paste with Ctrl+V, then clear your clipboard.'
    } catch {
      $status.Text = 'Clipboard busy. Try again or use Show password.'
    }
  })
  $window.Add_ContentRendered({
    $window.WindowState = 'Normal'
    [void]$window.Activate()
  })
  [void]$window.ShowDialog()
} finally {
  if ($visibleText) {$visibleText.Clear()}
  $secret.Dispose()
}
