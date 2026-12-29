public class MyStackProps {
    private String bucketName;
    public String getBucketName() {
        return this.bucketName;
    }
    public MyStackProps bucketName(String bucketName) {
        this.bucketName = bucketName;
        return this;
    }
    private Number retentionDays;
    public Number getRetentionDays() {
        return this.retentionDays;
    }
    public MyStackProps retentionDays(Number retentionDays) {
        this.retentionDays = retentionDays;
        return this;
    }
    private String lambda;
    public String getLambda() {
        return this.lambda;
    }
    public MyStackProps lambda(String lambda) {
        this.lambda = lambda;
        return this;
    }
}

public class MyStack extends Stack {
    public MyStack(Construct scope, String id, MyStackProps props) {
        super(scope, id, props);

        System.out.println(props.getBucketName());
        System.out.println(props.getLambda());
    }
}