class MyStackProps
{
    public string BucketName { get; set; }
    public int? RetentionDays { get; set; }
    public string? Lambda { get; set; }
}

class MyStack : cdk.Stack
{
    public MyStack(cdk.Construct scope, string id, MyStackProps props) : base(scope, id, props)
    {

        Console.WriteLine(props.BucketName);
        Console.WriteLine(props.Lambda);
    }
}